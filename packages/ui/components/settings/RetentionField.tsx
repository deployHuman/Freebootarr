"use client";

/**
 * The one editor for a hidden day-count retention leaf, shared by the Recovery
 * and Event log panes. The pane owns its section copy; this owns the draft,
 * the save/reset requests and the field-level error.
 */

import { useState } from "react";
import { apiJson, errorText } from "../../lib/api";
import {
  convertDuration,
  defaultDurationUnit,
  durationBoundsProblem,
  formatDurationAmount,
  formatDurationWithBase,
  isDurationUnit,
  parseDurationAmount,
  type DurationUnit,
} from "../../lib/duration";
import { invalidateApi } from "../../lib/useApi";
import type { SettingsDescription } from "../../lib/types";
import { DurationField } from "../controls";
import { Button } from "../ui";
import styles from "./settings.module.css";

interface RetentionDraft {
  readonly value: number | null;
  readonly text: string;
  readonly unit: DurationUnit;
}

export function RetentionField({
  settings,
  settingKey,
  label,
  noun,
  note,
  reloadPath,
  missingMessage,
  onSettingsSaved,
  onMessage,
  onError,
}: {
  /** The raw `/api/settings` rows, including the hidden leaf. */
  readonly settings: readonly SettingsDescription[];
  readonly settingKey: string;
  readonly label: string;
  /** Used in the saved/reset messages: "Saved {noun}: 14 days." */
  readonly noun: string;
  /** The audit note carried by the settings write. */
  readonly note: string;
  /** The pane route invalidated after a save or reset. */
  readonly reloadPath: string;
  readonly missingMessage: string;
  readonly onSettingsSaved: (settings?: readonly SettingsDescription[]) => void;
  readonly onMessage: (message: string | null) => void;
  readonly onError: (error: string | null) => void;
}) {
  const [draft, setDraft] = useState<RetentionDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);

  const setting = settings.find((row) => row.key === settingKey);
  if (setting === undefined) {
    return <p className="small muted">{missingMessage}</p>;
  }

  const baseUnit: DurationUnit = isDurationUnit(setting.unit) ? setting.unit : "days";
  const storedValue = typeof setting.value === "number" ? setting.value : null;
  const displayUnit: DurationUnit =
    draft !== null && isDurationUnit(draft.unit)
      ? draft.unit
      : defaultDurationUnit(storedValue, baseUnit, setting.max);
  const text =
    draft !== null
      ? draft.text
      : storedValue === null
        ? ""
        : formatDurationAmount(convertDuration(storedValue, baseUnit, displayUnit));
  const parsed = parseDurationAmount(text, displayUnit, baseUnit, true);
  const boundsProblem = parsed.ok
    ? durationBoundsProblem(parsed.value, { min: setting.min, max: setting.max }, baseUnit)
    : null;
  const valid = parsed.ok && boundsProblem === null;
  const dirty = valid && parsed.value !== setting.value;

  async function save(): Promise<void> {
    if (!dirty || !parsed.ok || saving) return;
    const value = parsed.value;
    setSaving(true);
    setFieldError(null);
    onMessage(null);
    onError(null);
    try {
      const result = await apiJson<{ changed: string[]; settings?: SettingsDescription[] }>(
        "/api/settings",
        "PATCH",
        { updates: [{ key: settingKey, value, note }] },
      );
      setDraft(null);
      onMessage(
        result.changed.length === 0
          ? "That retention value was already saved."
          : `Saved ${noun}: ${formatDurationWithBase(value, baseUnit)}.`,
      );
      invalidateApi("/api/settings", reloadPath);
      onSettingsSaved(result.settings);
    } catch (failure) {
      setFieldError(errorText(failure));
    } finally {
      setSaving(false);
    }
  }

  async function reset(): Promise<void> {
    if (saving) return;
    setSaving(true);
    setFieldError(null);
    onMessage(null);
    onError(null);
    try {
      const result = await apiJson<{ settings?: SettingsDescription[] }>(
        `/api/settings/${encodeURIComponent(settingKey)}`,
        "DELETE",
        {},
      );
      setDraft(null);
      onMessage(`Reset ${noun} to its default.`);
      invalidateApi("/api/settings", reloadPath);
      onSettingsSaved(result.settings);
    } catch (failure) {
      setFieldError(errorText(failure));
    } finally {
      setSaving(false);
    }
  }

  const defaultValue = typeof setting.default === "number" ? setting.default : 0;
  return (
    <>
      <div className="toolbar" style={{ alignItems: "flex-start" }}>
        <DurationField
          label={label}
          value={storedValue}
          text={draft !== null ? draft.text : undefined}
          unit={baseUnit}
          displayUnit={displayUnit}
          min={setting.min}
          max={setting.max}
          integer
          onChange={(value, nextText, unit) => {
            setDraft({ value, text: nextText, unit });
            setFieldError(null);
            onMessage(null);
          }}
          disabled={saving}
          error={fieldError}
          hint={setting.help}
        />
        <Button small variant="primary" onClick={() => void save()} disabled={!dirty || saving}>
          {saving ? "Saving…" : "Save retention"}
        </Button>
        {setting.isOverride && (
          <Button small variant="ghost" onClick={() => void reset()} disabled={saving}>
            Reset retention
          </Button>
        )}
      </div>
      <div className={`${styles.provenance} small faint`}>
        <code>{settingKey}</code>
        <span>Default: {formatDurationWithBase(defaultValue, baseUnit)}</span>
      </div>
    </>
  );
}
