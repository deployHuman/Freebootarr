"use client";

import type { ReactNode } from "react";
import { useId, useState } from "react";
import { apiJson, errorText } from "../../../lib/api";
import { invalidateApi, useApi } from "../../../lib/useApi";
import type { SettingsDescription, SettingsResponse } from "../../../lib/types";
import { Badge, Button, Card, ErrorNote } from "../../ui";

const API_KEY = "lookups.opensubtitles_api_key";
const USERNAME = "lookups.opensubtitles_username";
const PASSWORD = "lookups.opensubtitles_password";

interface ProviderView {
  readonly id: string;
  readonly label: string;
  readonly available: boolean;
  readonly reason: string | null;
}

interface ProvidersResponse {
  readonly providers: readonly ProviderView[];
}

function described(settings: SettingsResponse | null, key: string): SettingsDescription | undefined {
  return settings?.settings.find((entry) => entry.key === key);
}

function isConfigured(settings: SettingsResponse | null, key: string): boolean {
  const row = described(settings, key);
  if (row === undefined) return false;
  if (row.writeOnly === true) return row.value === null;
  return typeof row.value === "string" && row.value.trim().length > 0;
}

function valueOf(settings: SettingsResponse | null, key: string): string {
  const row = described(settings, key);
  if (row === undefined || row.writeOnly === true) return "";
  return typeof row.value === "string" ? row.value : "";
}

/**
 * Subtitles: the operator credential, provider health and the subtitle policy
 * rows. The credential uses the same write-only setting path and probe route as
 * every other lookup; a blank draft is untouched and Remove is its own action.
 */
export function SubtitlesTab({
  settings,
  renderSetting,
  onSettingsSaved,
}: {
  settings: readonly SettingsDescription[];
  renderSetting: (setting: SettingsDescription) => ReactNode;
  onSettingsSaved?: (() => void) | undefined;
}) {
  const snapshot = useApi<SettingsResponse>("/api/settings");
  const providers = useApi<ProvidersResponse>("/api/subtitles/providers");
  const idPrefix = useId();
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const [probing, setProbing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<string | null>(null);

  const rows = settings.filter((setting) => setting.group === "subtitles");
  const data = snapshot.data;
  const provider = providers.data?.providers.find((entry) => entry.id === "opensubtitles");

  async function save(key: string, value: string, label: string): Promise<void> {
    if (busy) return;
    if (value.trim().length === 0) {
      setError(`Type a ${label.toLowerCase()} before saving it.`);
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await apiJson<{ changed: string[] }>("/api/settings", "PATCH", {
        updates: [{ key, value: value.trim(), note: "set from Settings → Connections → Subtitles" }],
      });
      setDrafts((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      setMessage(`Saved ${label}.`);
      invalidateApi("/api/settings", "/api/subtitles/providers");
      onSettingsSaved?.();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function remove(key: string): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await apiJson<{ changed: string[] }>("/api/settings", "PATCH", {
        updates: [{ key, value: "", note: "removed from Settings → Connections → Subtitles" }],
      });
      setDrafts((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      setMessage("Removed the saved credential.");
      invalidateApi("/api/settings", "/api/subtitles/providers");
      onSettingsSaved?.();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function probe(): Promise<void> {
    if (probing) return;
    setProbing(true);
    setProbeResult(null);
    try {
      const candidate = (drafts[API_KEY] ?? "").trim();
      const result = await apiJson<{ ok: boolean; status: number | null; reason: string | null }>(
        "/api/subtitles/providers/opensubtitles/probe",
        "POST",
        candidate === "" ? {} : { key: candidate },
      );
      setProbeResult(
        result.ok
          ? `Provider answered${result.status === null ? "" : ` (${result.status})`}.`
          : `Provider refused: ${result.reason ?? "unknown reason"}${result.status === null ? "" : ` (${result.status})`}.`,
      );
    } catch (failure) {
      setProbeResult(errorText(failure));
    } finally {
      setProbing(false);
    }
  }

  function fieldRow(key: string, label: string, hint: string, secret: boolean, saveLabel: string): ReactNode {
    const id = `${idPrefix}-${key}`;
    const stored = isConfigured(data, key);
    const storedValue = valueOf(data, key);
    const value = drafts[key] ?? (secret ? "" : storedValue);
    return (
      <div key={key} className="field" data-lookup={key}>
        <div className="row between">
          <label className="field-label" htmlFor={id}>{label}</label>
          <Badge tone={stored ? "ready" : "neutral"}>{stored ? "Configured" : "Not configured"}</Badge>
        </div>
        <span className="field-hint">{hint}</span>
        <input
          id={id}
          className="input"
          type={secret ? "password" : "text"}
          value={value}
          placeholder={stored && secret ? "Replace the saved value" : saveLabel}
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          onChange={(event) => {
            setMessage(null);
            setDrafts((current) => ({ ...current, [key]: event.target.value }));
          }}
        />
        <div className="row">
          <Button
            small
            disabled={busy || value.trim().length === 0}
            onClick={() => void save(key, value, label)}
          >
            Save
          </Button>
          {secret && stored && (
            <Button small variant="ghost" disabled={busy} onClick={() => void remove(key)}>
              Remove
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="stack">
      <Card
        title="Subtitle providers"
        subtitle="Looked up directly from your instance; no project-run subtitle service sits in between."
      >
        <div className="stack" style={{ gap: 12 }}>
          {providers.data !== null && (
            <p className="field-hint" role="status">
              {provider?.available
                ? `${provider.label} is configured and answers searches.`
                : `No subtitle provider is configured${provider?.reason === undefined ? "" : `: ${provider.reason}`}.`}
            </p>
          )}
          {snapshot.error !== null && <ErrorNote>{snapshot.error}</ErrorNote>}
          {error !== null && <ErrorNote>{error}</ErrorNote>}
          {message !== null && <p className="field-hint" role="status">{message}</p>}
          {fieldRow(
            API_KEY,
            "OpenSubtitles API key",
            "From your OpenSubtitles.com developer profile. Stored write-only and encrypted at rest.",
            true,
            "Paste the API key",
          )}
          {fieldRow(
            USERNAME,
            "OpenSubtitles username (optional)",
            "Optional account username. With the password it raises the daily download quota.",
            false,
            "Account username",
          )}
          {fieldRow(
            PASSWORD,
            "OpenSubtitles password (optional)",
            "Optional account password, stored write-only and encrypted at rest.",
            true,
            "Account password",
          )}
          <div className="row">
            <Button small variant="ghost" disabled={probing} onClick={() => void probe()}>
              {probing ? "Testing…" : "Test provider"}
            </Button>
            {probeResult !== null && (
              <span className="field-hint" role="status">{probeResult}</span>
            )}
          </div>
        </div>
      </Card>

      {rows.length > 0 && (
        <Card
          title="Subtitle policy"
          subtitle="Languages, provider order and automatic fetching after import."
        >
          {rows.map((setting) => renderSetting(setting))}
        </Card>
      )}
    </div>
  );
}
