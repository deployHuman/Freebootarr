"use client";

/**
 * The optional online lookups.
 *
 * The library is identified and organised locally; these services add metadata,
 * artwork and fingerprint matching, and every one of them is optional. MusicBrainz
 * needs no field at all: its contact identifies the program, not the operator, so
 * the resolver supplies the project's own address. TMDb and AcoustID are
 * write-only settings: the payload reports `null` for a stored key and `""` for a
 * blank one, never the text, so this form holds drafts locally and never writes a
 * stored secret back into an input.
 *
 * A blank draft is untouched, not a clear — the same distinction the settings
 * page makes for password-shaped fields. Removing a saved key is its own action,
 * and it says what it means: a non-empty environment variable takes over again.
 */

import Link from "next/link";
import { useId, useState } from "react";
import { apiJson, errorText } from "../../lib/api";
import { invalidateApi, useApi } from "../../lib/useApi";
import type { Diagnostics, SettingsDescription, SettingsResponse } from "../../lib/types";
import { Badge, Button, ErrorNote } from "../ui";

const TMDB_KEY = "lookups.tmdb_api_key";
const OMDB_KEY = "lookups.omdb_api_key";
const FANARTTV_KEY = "lookups.fanarttv_api_key";
const ACOUSTID_KEY = "lookups.acoustid_api_key";
const MB_BASE_URL_KEY = "lookups.musicbrainz_base_url";
const FINGERPRINT_KEY = "library.fingerprint";
const MB_OFFICIAL_URL = "https://musicbrainz.org/ws/2";

interface SecretRow {
  readonly key: string;
  readonly label: string;
  readonly hint: string;
  readonly href: string;
  readonly linkLabel: string;
  /** The provider id whose probe tests this key, typed or saved. */
  readonly probeProvider: string;
}

const SECRET_ROWS: readonly SecretRow[] = [
  {
    key: TMDB_KEY,
    label: "TMDb credential",
    hint:
      "From TMDb → Settings → API: paste either the API Key (v3 auth) or the Read Access Token (v4).",
    href: "https://www.themoviedb.org/settings/api",
    linkLabel: "Open TMDb's API settings",
    probeProvider: "tmdb",
  },
  {
    key: OMDB_KEY,
    label: "OMDb API key",
    hint: "Optional. Use your own key to add ratings such as IMDb and Metacritic to title details when available.",
    href: "https://www.omdbapi.com/apikey.aspx",
    linkLabel: "Get your own OMDb key",
    probeProvider: "omdb",
  },
  {
    key: FANARTTV_KEY,
    label: "Fanart.tv API key",
    hint:
      "Optional. Adds banners, clearart, disc art, landscapes and extra logos to film and TV metadata writes. Run Library → Metadata & artwork to refresh and preview-write.",
    href: "https://fanart.tv/get-an-api-key/",
    linkLabel: "Get a Fanart.tv API key",
    probeProvider: "fanarttv",
  },
  {
    key: ACOUSTID_KEY,
    label: "AcoustID application key",
    hint: "Free, and needs a MusicBrainz account. Create one under 'New application'.",
    href: "https://acoustid.org/new-application",
    linkLabel: "Create an AcoustID application",
    probeProvider: "acoustid",
  },
];

interface SettingUpdate {
  key: string;
  value: string | boolean;
  note: string;
}

/** A key flat in `values` today, nested in the resolved document on older servers. */
function leafValue(values: Record<string, unknown>, key: string): unknown {
  if (key in values) return values[key];
  return key.split(".").reduce<unknown>(
    (value, part) =>
      typeof value === "object" && value !== null
        ? (value as Record<string, unknown>)[part]
        : undefined,
    values,
  );
}

function described(settings: SettingsResponse | null, key: string): SettingsDescription | undefined {
  return settings?.settings.find((entry) => entry.key === key);
}

/** Write-only keys are `null` when stored and `""` when blank; readable text is its own value. */
function configured(settings: SettingsResponse | null, key: string): boolean {
  const row = described(settings, key);
  if (row !== undefined && row.writeOnly === true) return row.value === null;
  return leafValue(settings?.values ?? {}, key) === null;
}

/** Readable text leaves carry their own value; a stored secret reports null. */
function textValue(settings: SettingsResponse | null, key: string): string {
  const value = leafValue(settings?.values ?? {}, key);
  return typeof value === "string" ? value : "";
}

/** Blank keeps the official host; anything else must be an absolute http(s) URL. */
function baseUrlProblem(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol === "http:" || url.protocol === "https:") return null;
  } catch {
    // fall through to the one message
  }
  return "Enter an absolute http(s) URL, or leave the field blank for the official MusicBrainz host.";
}

function storedFingerprint(settings: SettingsResponse | null): boolean {
  const row = described(settings, FINGERPRINT_KEY);
  const value = row !== undefined ? row.value : leafValue(settings?.values ?? {}, FINGERPRINT_KEY);
  return value !== false;
}

function fingerprintToolLine(fingerprint: NonNullable<Diagnostics["fingerprint"]>): string {
  if (fingerprint.reason === null && fingerprint.version !== null) {
    return `Fingerprint tool ready: ${fingerprint.version}${fingerprint.path === null ? "" : ` (${fingerprint.path})`}.`;
  }
  if (fingerprint.path === null) {
    return `Fingerprint tool not found: "${fingerprint.configured}" is not available on the server. Untagged music will not be fingerprinted.`;
  }
  return `Fingerprint tool could not run: "${fingerprint.configured}" failed its version check. Untagged music will not be fingerprinted.`;
}

export function ExternalLookups({
  onSaved,
  onNext,
  mode = "setup",
}: {
  /** Re-read the page's own copies after a save; this component invalidates its own. */
  onSaved?: (() => void) | undefined;
  /** Leave the step without writing. Falls back to `onSaved`. */
  onNext?: (() => void) | undefined;
  /** The setup wizard keeps its skip control; the settings pane is the destination itself. */
  mode?: "setup" | "settings";
}) {
  const settings = useApi<SettingsResponse>("/api/settings");
  // Settings owns the tool status beside the toggle; the setup step only collects credentials.
  const diagnostics = useApi<Diagnostics>(mode === "settings" ? "/api/diagnostics" : null);
  const fingerprintTool = diagnostics.data?.fingerprint;
  const note = mode === "setup" ? "set from /setup" : "set from Settings → Connections → Metadata";
  const hintClass = mode === "setup" ? "setup-hint" : "field-hint";
  const idPrefix = useId();
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [fingerprintDraft, setFingerprintDraft] = useState<boolean | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [probing, setProbing] = useState<string | null>(null);
  const [probeResults, setProbeResults] = useState<Readonly<Record<string, string>>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const snapshot = settings.data;
  const draftOf = (key: string): string => drafts[key] ?? "";
  const savedBaseUrl = textValue(snapshot, MB_BASE_URL_KEY);
  const baseUrl = drafts[MB_BASE_URL_KEY] ?? savedBaseUrl;
  const baseUrlChanged = baseUrl.trim() !== savedBaseUrl.trim();
  const fingerprint = fingerprintDraft ?? storedFingerprint(snapshot);
  const acoustidReady = configured(snapshot, ACOUSTID_KEY) || draftOf(ACOUSTID_KEY).trim() !== "";
  // Older payloads do not carry the list; an absent list means every scope is live.
  const enabled = snapshot?.enabledMediaTypes ?? ["music", "movie", "tv"];
  const filmsEnabled = enabled.includes("movie") || enabled.includes("tv");

  function changeDraft(key: string, value: string): void {
    setMessage(null);
    setDrafts((current) => ({ ...current, [key]: value }));
  }

  function pendingUpdates(): SettingUpdate[] {
    // A blank draft is untouched: clearing a stored key is the settings page's
    // Reset, not something this form infers from an empty box.
    const updates: SettingUpdate[] = [];
    for (const row of SECRET_ROWS) {
      const draft = draftOf(row.key).trim();
      if (draft !== "") updates.push({ key: row.key, value: draft, note });
    }
    if (fingerprintDraft !== null && fingerprintDraft !== storedFingerprint(snapshot)) {
      updates.push({ key: FINGERPRINT_KEY, value: fingerprintDraft, note });
    }
    if (drafts[MB_BASE_URL_KEY] !== undefined && baseUrlChanged) {
      updates.push({ key: MB_BASE_URL_KEY, value: baseUrl.trim(), note });
    }
    return updates;
  }

  async function save(): Promise<void> {
    if (busy) return;
    if (snapshot === null) {
      setError("The settings have not loaded yet. Try again in a moment.");
      return;
    }
    const baseDraft = drafts[MB_BASE_URL_KEY];
    if (baseDraft !== undefined) {
      const problem = baseUrlProblem(baseDraft);
      if (problem !== null) {
        setError(problem);
        return;
      }
    }
    const updates = pendingUpdates();
    if (updates.length === 0) {
      setMessage("Nothing changed, so no key was written.");
      onSaved?.();
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await apiJson<{ changed: string[] }>("/api/settings", "PATCH", { updates });
      setMessage(
        result.changed.length === 0
          ? "Those values were already saved."
          : `Saved ${result.changed.length} setting${result.changed.length === 1 ? "" : "s"}.`,
      );
      setDrafts({});
      setFingerprintDraft(null);
      invalidateApi("/api/settings", "/api/setup", "/api/discover/details");
      onSaved?.();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function saveRow(row: SecretRow): Promise<void> {
    if (busy || probing !== null) return;
    if (snapshot === null) {
      setError("The settings have not loaded yet. Try again in a moment.");
      return;
    }
    const draft = draftOf(row.key).trim();
    if (draft === "") {
      setError("Type a key before saving it.");
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await apiJson<{ changed: string[] }>("/api/settings", "PATCH", {
        updates: [{ key: row.key, value: draft, note }],
      });
      setDrafts((current) => {
        const next = { ...current };
        delete next[row.key];
        return next;
      });
      setMessage(
        result.changed.length === 0
          ? `${row.label} was already saved.`
          : `Saved ${row.label}.`,
      );
      invalidateApi("/api/settings", "/api/setup", "/api/discover/details");
      onSaved?.();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function remove(key: string): Promise<void> {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await apiJson<{ changed: string[] }>("/api/settings", "PATCH", {
        updates: [{ key, value: "", note }],
      });
      setRemoving(null);
      setDrafts((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      setMessage("Removed the saved key.");
      invalidateApi("/api/settings", "/api/setup", "/api/discover/details");
      onSaved?.();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function writeBaseUrl(value: string, saved: string): Promise<void> {
    if (busy) return;
    const problem = baseUrlProblem(value);
    if (problem !== null) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await apiJson<{ changed: string[] }>("/api/settings", "PATCH", {
        updates: [{ key: MB_BASE_URL_KEY, value: value.trim(), note }],
      });
      setDrafts((current) => {
        const next = { ...current };
        delete next[MB_BASE_URL_KEY];
        return next;
      });
      setMessage(
        result.changed.length === 0
          ? "The MusicBrainz address was already saved."
          : saved,
      );
      invalidateApi("/api/settings", "/api/setup", "/api/discover/details");
      onSaved?.();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  function skip(): void {
    if (onNext !== undefined) onNext();
    else onSaved?.();
  }

  /**
   * Test the key in the field when one was typed, otherwise the saved key. A
   * candidate key is posted to the server's probe route and never stored.
   */
  async function probe(provider: string, key: string): Promise<void> {
    const candidate = key.trim();
    setProbing(provider);
    setProbeResults((current) => {
      const next = { ...current };
      delete next[provider];
      return next;
    });
    try {
      const result = await apiJson<{ ok: boolean; status: number | null; reason: string | null }>(
        `/api/metadata/providers/${encodeURIComponent(provider)}/probe`,
        "POST",
        candidate === "" ? {} : { key: candidate },
      );
      setProbeResults((current) => ({
        ...current,
        [provider]: result.ok
          ? `Answered${result.status === null ? "" : ` (${result.status})`}`
          : `${result.reason ?? "refused"}${result.status === null ? "" : ` (${result.status})`}`,
      }));
    } catch (failure) {
      setProbeResults((current) => ({ ...current, [provider]: errorText(failure) }));
    } finally {
      setProbing(null);
    }
  }

  function secretRow(row: SecretRow) {
    const id = `${idPrefix}-${row.key}`;
    const stored = configured(snapshot, row.key);
    const probeProvider = row.probeProvider;
    const draft = draftOf(row.key);
    const unsavedDraft = draft.trim() !== "";
    const canTest = stored || unsavedDraft;
    return (
      <div key={row.key} className="field" data-lookup={row.key}>
        <div className="row between">
          <label className="field-label" htmlFor={id}>{row.label}</label>
          <Badge tone={stored ? "ready" : "neutral"}>{stored ? "Configured" : "Not configured"}</Badge>
        </div>
        <span className="field-hint">
          {row.hint}{" "}
          <a href={row.href} target="_blank" rel="noreferrer">{row.linkLabel}</a>
        </span>
        <input
          id={id}
          className="input"
          type="text"
          value={draft}
          placeholder={stored ? "Replace the saved key" : "Paste the key"}
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          onChange={(event) => {
            changeDraft(row.key, event.target.value);
            setProbeResults((current) => {
              if (current[probeProvider] === undefined) return current;
              const next = { ...current };
              delete next[probeProvider];
              return next;
            });
          }}
        />
        {removing !== row.key && (
          <div className="row">
            <Button
              small
              disabled={busy || probing !== null || !unsavedDraft}
              title={unsavedDraft ? "Save this key" : "Type a key to save"}
              onClick={() => void saveRow(row)}
            >
              Save
            </Button>
            <Button
              small
              variant="ghost"
              disabled={busy || probing !== null || !canTest}
              title={unsavedDraft ? "Test the typed key" : "Test the saved key"}
              onClick={() => void probe(probeProvider, draft)}
            >
              {probing === probeProvider ? "Testing…" : "Test"}
            </Button>
            {stored && (
              <Button small variant="ghost" disabled={busy} onClick={() => setRemoving(row.key)}>
                Remove
              </Button>
            )}
          </div>
        )}
        {probeResults[probeProvider] !== undefined && (
          <span className="field-hint" role="status">
            {probeResults[probeProvider]}
          </span>
        )}
        {stored && removing === row.key && (
          <div className="stack" style={{ gap: 6 }}>
            <span className="field-hint" role="alert">
              Removing the saved key hands this back to the environment: a non-empty environment
              variable for this key would take over again.
            </span>
            <div className="row">
              <Button small variant="danger" disabled={busy} onClick={() => void remove(row.key)}>
                Remove key
              </Button>
              <Button small variant="ghost" disabled={busy} onClick={() => setRemoving(null)}>
                Keep key
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="stack" style={{ gap: 14 }}>
      <p className={hintClass} style={{ marginTop: 0 }}>
        Freebootarr identifies and organises your library locally. These services add online
        metadata, artwork and fingerprint matching. None are required; each one switches on when
        its credential is saved. Your instance calls them directly — no project-run service sits
        in between.
      </p>
      {/* The one question this step must answer before it asks for a key. Kept
          short on purpose: the per-row hints carry the how, this carries the
          why, and neither repeats the other. */}
      <p
        className={hintClass}
        data-testid={mode === "setup" ? "lookups-why" : undefined}
        style={{ marginTop: 0 }}
      >
        <strong>Why a key?</strong> TMDb, OMDb, Fanart.tv and AcoustID refuse requests from anonymous
        applications, so each issues a free key to whoever runs an install. The key is stored
        in this database only, is never shown again after saving, and is sent to that service
        and nowhere else. OMDb adds optional ratings on top of TMDb. Music metadata needs no key.
      </p>

      {settings.error !== null && <ErrorNote>{settings.error}</ErrorNote>}
      {snapshot === null && (
        <p className="setup-hint" role="status">
          {settings.loading ? "Reading the saved lookups…" : "The saved lookups are unavailable."}
        </p>
      )}

      {snapshot !== null && (
        <>
          {filmsEnabled ? (
            SECRET_ROWS.filter((row) => row.key !== ACOUSTID_KEY).map(secretRow)
          ) : (
            <details data-lookup="tmdb-disclosure">
              <summary>Also configure films and TV</summary>
              {SECRET_ROWS.filter((row) => row.key !== ACOUSTID_KEY).map(secretRow)}
            </details>
          )}

          {SECRET_ROWS.filter((row) => row.key === ACOUSTID_KEY).map(secretRow)}

          <div className="field" data-lookup={FINGERPRINT_KEY}>
            <label className="row between" style={{ cursor: acoustidReady ? "pointer" : "default" }}>
              <span>
                <span className="field-label">Fingerprint untagged music</span>
                <span className="field-hint" style={{ display: "block" }}>
                  Uses fpcalc and the AcoustID key, one track at a time.
                </span>
              </span>
              <input
                type="checkbox"
                checked={fingerprint}
                disabled={busy || !acoustidReady}
                aria-label="Fingerprint untagged music"
                onChange={(event) => {
                  setMessage(null);
                  setFingerprintDraft(event.target.checked);
                }}
              />
            </label>
            {mode === "settings" && fingerprintTool !== undefined && (
              <span className="field-hint" data-testid="fingerprint-tool">
                {fingerprintToolLine(fingerprintTool)}{" "}
                <Link href="/diagnostics">Open Diagnostics</Link>
              </span>
            )}
            {mode === "settings" && diagnostics.error !== null && (
              <span className="field-hint" data-testid="fingerprint-tool">
                Fingerprint tool status unavailable: {diagnostics.error}.{" "}
                <Link href="/diagnostics">Open Diagnostics</Link>
              </span>
            )}
            {mode === "settings" && diagnostics.data !== null && fingerprintTool === undefined && (
              <span className="field-hint" data-testid="fingerprint-tool">
                The server did not report a fingerprint tool.{" "}
                <Link href="/diagnostics">Open Diagnostics</Link>
              </span>
            )}
            {mode === "settings" && diagnostics.loading && (
              <span className="field-hint" role="status">
                Checking the fingerprint tool…
              </span>
            )}
            {!acoustidReady && <span className="field-hint">Disabled until the AcoustID key is saved.</span>}
          </div>

          {mode === "settings" && (
            <div className="field" data-lookup={MB_BASE_URL_KEY}>
              <div className="row between">
                <label className="field-label" htmlFor={`${idPrefix}-${MB_BASE_URL_KEY}`}>
                  MusicBrainz API address
                </label>
                <Badge tone="ready">{savedBaseUrl === "" ? "Official host" : "Custom"}</Badge>
              </div>
              <span className="field-hint">
                A MusicBrainz-compatible web service. Blank keeps the official host at{" "}
                <span className="mono">{MB_OFFICIAL_URL}</span>; point it at a mirror or a local
                proxy when the official host is slow. Answered payloads are also cached in this
                database, so a repeated lookup does not ask again.
              </span>
              <input
                id={`${idPrefix}-${MB_BASE_URL_KEY}`}
                className="input"
                type="url"
                inputMode="url"
                value={baseUrl}
                placeholder={MB_OFFICIAL_URL}
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
                onChange={(event) => changeDraft(MB_BASE_URL_KEY, event.target.value)}
              />
              {(baseUrlChanged || baseUrlProblem(baseUrl) !== null) && (
                <div className="row">
                  <Button
                    small
                    disabled={busy || !baseUrlChanged || baseUrlProblem(baseUrl) !== null}
                    onClick={() =>
                      void writeBaseUrl(
                        baseUrl,
                        "Saved the MusicBrainz API address. The next lookup uses it.",
                      )
                    }
                  >
                    Save address
                  </Button>
                  {savedBaseUrl !== "" && (
                    <Button
                      small
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void writeBaseUrl(
                          "",
                          "Cleared the custom address; the official MusicBrainz host is back.",
                        )
                      }
                    >
                      Use official host
                    </Button>
                  )}
                </div>
              )}
              {baseUrlProblem(baseUrl) !== null && (
                <span className="field-hint" role="alert">
                  {baseUrlProblem(baseUrl)}
                </span>
              )}
            </div>
          )}

          <div className="field" data-lookup="cover-art-archive">
            <div className="row between">
              <span className="field-label">Cover Art Archive</span>
              <Badge tone="ready">No account needed</Badge>
            </div>
            <span className="field-hint">
              Artwork comes from the Cover Art Archive; no credential exists to add.{" "}
              <a href="https://coverartarchive.org/" target="_blank" rel="noreferrer">
                coverartarchive.org
              </a>
            </span>
          </div>

          <div className="row">
            <Button variant="primary" onClick={() => void save()} disabled={busy}>
              {busy ? "Saving…" : "Save lookups"}
            </Button>
            {mode === "setup" ? (
              <Button variant="ghost" onClick={skip} disabled={busy}>
                Skip for now
              </Button>
            ) : null}
          </div>
          {message !== null && <p className="setup-success" role="status">{message}</p>}
          {error !== null && <ErrorNote>{error}</ErrorNote>}
        </>
      )}
    </div>
  );
}
