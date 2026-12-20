"use client";

/**
 * The one place a running Lidarr's API is configured.
 *
 * Lidarr is a migration source, not part of this library: the scan reuses the
 * matching it already did, then Freebootarr organises and owns the files. The
 * fields live beside the scan that consumes them rather than on Settings, and
 * the connection is HTTP only — never Lidarr's database or a shared volume.
 */

import { useId, useState } from "react";
import { apiJson, errorText } from "../lib/api";
import { invalidateApi } from "../lib/useApi";
import type { SettingsDescription } from "../lib/types";
import { Badge, Button, ErrorNote } from "./ui";
import { NumberField, TextField, parseNumeric } from "./controls";

const URL_KEY = "library.lidarr_url";
const API_KEY = "library.lidarr_api_key";
const CONCURRENCY_KEY = "library.lidarr_concurrency";
const MAX_ARTISTS_KEY = "library.lidarr_max_artists";
const NOTE = "set from Scan & import";

interface SettingUpdate {
  key: string;
  value: string | number;
  note: string;
}

function rowOf(
  rows: readonly SettingsDescription[],
  key: string,
): SettingsDescription | undefined {
  return rows.find((row) => row.key === key);
}

function textOf(rows: readonly SettingsDescription[], key: string): string {
  const value = rowOf(rows, key)?.value;
  return typeof value === "string" ? value : "";
}

function numberOf(rows: readonly SettingsDescription[], key: string, fallback: number): number {
  const value = rowOf(rows, key)?.value;
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function numberProblem(
  row: SettingsDescription | undefined,
  raw: string,
): string | null {
  if (row === undefined) return "This setting is unavailable.";
  const parsed = parseNumeric(raw, true);
  if (!parsed.ok) {
    if (parsed.reason === "empty") return "A value is required.";
    if (parsed.reason === "not-an-integer") return "Enter a whole number.";
    return "Enter a number.";
  }
  if (row.min !== null && parsed.value < row.min) return `Must be at least ${row.min}.`;
  if (row.max !== null && parsed.value > row.max) return `Must be at most ${row.max}.`;
  return null;
}

export function LidarrImportPanel({
  settings,
  onSaved,
}: {
  /** The current `/api/settings` rows, or null while they are still loading. */
  readonly settings: readonly SettingsDescription[] | null;
  /** Receives the updated rows from a successful save; null asks the parent to reload. */
  readonly onSaved: (settings: readonly SettingsDescription[] | null) => void;
}) {
  const idPrefix = useId();
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (settings === null) {
    return <p className="small muted" style={{ margin: "8px 0 0" }}>Reading the saved Lidarr import settings…</p>;
  }

  const rows = [
    rowOf(settings, URL_KEY),
    rowOf(settings, API_KEY),
    rowOf(settings, CONCURRENCY_KEY),
    rowOf(settings, MAX_ARTISTS_KEY),
  ];
  if (rows.some((row) => row === undefined)) {
    return (
      <p className="small muted" style={{ margin: "8px 0 0" }}>
        This server does not publish the Lidarr import settings.
      </p>
    );
  }

  const keyRow = rows[1] as SettingsDescription;
  const concurrencyRow = rows[2] as SettingsDescription;
  const maxArtistsRow = rows[3] as SettingsDescription;
  const initialUrl = textOf(settings, URL_KEY);
  const initialConcurrency = numberOf(settings, CONCURRENCY_KEY, 4);
  const initialMaxArtists = numberOf(settings, MAX_ARTISTS_KEY, 2_000);
  const configured = keyRow.writeOnly === true && keyRow.value === null;
  const draftOf = (key: string, fallback: string): string => drafts[key] ?? fallback;

  const url = draftOf(URL_KEY, initialUrl).trim();
  const apiKey = draftOf(API_KEY, "").trim();
  const concurrencyText = draftOf(CONCURRENCY_KEY, String(initialConcurrency)).trim();
  const maxArtistsText = draftOf(MAX_ARTISTS_KEY, String(initialMaxArtists)).trim();
  const concurrencyError = numberProblem(concurrencyRow, concurrencyText);
  const maxArtistsError = numberProblem(maxArtistsRow, maxArtistsText);

  function change(key: string, value: string): void {
    setMessage(null);
    setError(null);
    setDrafts((current) => ({ ...current, [key]: value }));
  }

  function pendingUpdates(): SettingUpdate[] {
    const updates: SettingUpdate[] = [];
    if (url !== initialUrl.trim()) {
      updates.push({ key: URL_KEY, value: url, note: NOTE });
    }
    // A blank secret draft is untouched, not a clear; removing the saved key is
    // the explicit action below.
    if (apiKey !== "") {
      updates.push({ key: API_KEY, value: apiKey, note: NOTE });
    }
    const concurrency = parseNumeric(concurrencyText, true);
    if (
      concurrency.ok &&
      concurrency.value !== initialConcurrency
    ) {
      updates.push({ key: CONCURRENCY_KEY, value: concurrency.value, note: NOTE });
    }
    const maxArtists = parseNumeric(maxArtistsText, true);
    if (maxArtists.ok && maxArtists.value !== initialMaxArtists) {
      updates.push({ key: MAX_ARTISTS_KEY, value: maxArtists.value, note: NOTE });
    }
    return updates;
  }

  async function save(): Promise<void> {
    if (busy || concurrencyError !== null || maxArtistsError !== null) return;
    const updates = pendingUpdates();
    if (updates.length === 0) {
      setMessage("Nothing changed, so nothing was written.");
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await apiJson<{ changed: string[]; settings?: SettingsDescription[] }>(
        "/api/settings",
        "PATCH",
        { updates },
      );
      setMessage(
        result.changed.length === 0
          ? "Those values were already saved."
          : `Saved ${result.changed.length} Lidarr import setting${result.changed.length === 1 ? "" : "s"}.`,
      );
      setDrafts({});
      invalidateApi("/api/settings");
      onSaved(result.settings ?? null);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function removeKey(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await apiJson<{ changed: string[]; settings?: SettingsDescription[] }>(
        "/api/settings",
        "PATCH",
        { updates: [{ key: API_KEY, value: "", note: NOTE }] },
      );
      setRemoving(false);
      setDrafts((current) => {
        const next = { ...current };
        delete next[API_KEY];
        return next;
      });
      setMessage("Removed the saved Lidarr API key.");
      invalidateApi("/api/settings");
      onSaved(result.settings ?? null);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  const apiKeyId = `${idPrefix}-lidarr-key`;

  return (
    <div className="stack" style={{ gap: 10, marginTop: 8 }} data-lidarr-import="panel">
      <p className="small muted" style={{ margin: 0 }}>
        Optional and read-only: reuse the matching a running Lidarr already did, over its own
        HTTP API. Freebootarr never opens Lidarr&rsquo;s database and needs no volume or mount
        shared with it.
      </p>

      <TextField
        label="Lidarr address"
        value={draftOf(URL_KEY, initialUrl)}
        onChange={(next) => change(URL_KEY, next)}
        type="url"
        allowEmpty
        hint="The base URL this server can reach, e.g. http://lidarr:8686"
        disabled={busy}
      />

      <div className="field" data-lidarr-import="api-key">
        <div className="row between">
          <label className="field-label" htmlFor={apiKeyId}>
            Lidarr API key
          </label>
          <Badge tone={configured ? "ready" : "neutral"}>
            {configured ? "Configured" : "Not configured"}
          </Badge>
        </div>
        <span className="field-hint">
          From Lidarr&rsquo;s Settings → General → Security. Stored write-only; leave blank to
          keep the saved key.
        </span>
        <input
          id={apiKeyId}
          className="input"
          type="password"
          autoComplete="off"
          value={draftOf(API_KEY, "")}
          placeholder={configured ? "Replace the saved key" : "Paste the key"}
          disabled={busy}
          onChange={(event) => change(API_KEY, event.target.value)}
        />
        {configured && !removing && (
          <div className="row">
            <Button small variant="ghost" disabled={busy} onClick={() => setRemoving(true)}>
              Remove saved key
            </Button>
          </div>
        )}
        {configured && removing && (
          <div className="stack" style={{ gap: 6 }}>
            <span className="field-hint" role="alert">
              Removing the saved key stops the scan reusing Lidarr&rsquo;s matching over the API.
            </span>
            <div className="row">
              <Button small variant="danger" disabled={busy} onClick={() => void removeKey()}>
                Remove key
              </Button>
              <Button small variant="ghost" disabled={busy} onClick={() => setRemoving(false)}>
                Keep key
              </Button>
            </div>
          </div>
        )}
      </div>

      <div className="toolbar" style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
        <NumberField
          label="Requests in flight"
          value={initialConcurrency}
          text={draftOf(CONCURRENCY_KEY, String(initialConcurrency))}
          min={concurrencyRow.min}
          max={concurrencyRow.max}
          integer
          unit={concurrencyRow.unit}
          onChange={(_value, raw) => change(CONCURRENCY_KEY, raw)}
          disabled={busy}
        />
        <NumberField
          label="Artist cap"
          value={initialMaxArtists}
          text={draftOf(MAX_ARTISTS_KEY, String(initialMaxArtists))}
          min={maxArtistsRow.min}
          max={maxArtistsRow.max}
          integer
          unit={maxArtistsRow.unit}
          onChange={(_value, raw) => change(MAX_ARTISTS_KEY, raw)}
          disabled={busy}
        />
      </div>

      <div className="row">
        <Button
          variant="primary"
          small
          disabled={busy || concurrencyError !== null || maxArtistsError !== null}
          onClick={() => void save()}
        >
          {busy ? "Saving…" : "Save Lidarr import"}
        </Button>
        {message !== null && (
          <span className="small" role="status" style={{ color: "var(--green)" }}>
            {message}
          </span>
        )}
      </div>
      {error !== null && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}
