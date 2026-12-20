"use client";

import Link from "next/link";
import { Badge, formatDate } from "../ui";
import { SettingControl } from "../controls";
import styles from "./settings.module.css";
import type { SettingsDescription } from "../../lib/types";

const SCOPE_LABEL: Record<SettingsDescription["scope"], string> = {
  shared: "Shared",
  music: "Music",
  movie: "Movies",
  tv: "TV",
};
import {
  RECOVERY_OWNERS,
  formatValue,
  settingLabel,
  tasteSummary,
} from "./settings-page-model";

export function SettingRow({
  setting,
  draft,
  text,
  durationUnit,
  busy,
  serverError,
  clientError,
  onChange,
  onReset,
  onOpenRecovery,
}: {
  setting: SettingsDescription;
  draft: unknown;
  text: string | undefined;
  durationUnit?: string | undefined;
  busy: boolean;
  serverError: string | null;
  clientError: string | null;
  onChange: (value: unknown, text?: string, durationUnit?: string) => void;
  onReset: () => void;
  onOpenRecovery: () => void;
}) {
  const error = clientError ?? serverError;
  const linkedToTaste = setting.group === "taste";
  const writeOnly = setting.writeOnly === true;
  const label = settingLabel(setting);

  return (
    <div
      id={`setting-${setting.key}`}
      className={styles.settingRow}
      data-setting={setting.key}
      data-scope={setting.scope}
    >
      <div className={styles.editor}>
        {linkedToTaste ? (
          <div className="field">
            <span className="field-label">{label}</span>
            <span className="field-hint">{tasteSummary(setting)}</span>
            {setting.help !== null && <span className="field-hint">{setting.help}</span>}
            {error !== null && (
              <span className="field-error" role="alert">
                {error}
              </span>
            )}
            <div className="row">
              <Link className="button small ghost" href="/taste">
                Edit on Taste
              </Link>
            </div>
          </div>
        ) : (
          <SettingControl
            setting={{ ...setting, label }}
            value={draft}
            savedValue={setting.value}
            text={text}
            durationUnit={durationUnit}
            onChange={onChange}
            disabled={busy}
            error={error}
          />
        )}
      </div>

      <div className={styles.meta}>
        <Badge tone="neutral">{SCOPE_LABEL[setting.scope]}</Badge>
        {!writeOnly && <span className="small muted">Default: {formatValue(setting, setting.default)}</span>}
        {writeOnly ? (
          <Badge tone={setting.value === null ? "ready" : "neutral"}>
            {setting.value === null ? "Configured" : "Not configured"}
          </Badge>
        ) : (
          setting.isOverride && <Badge tone="deferred">Override</Badge>
        )}
        {setting.isOverride && (
          <button
            type="button"
            className="button small ghost"
            onClick={onReset}
            disabled={busy}
            aria-label={`${writeOnly ? "Clear" : "Reset"} ${label}`}
          >
            {writeOnly ? "Clear" : "Reset"}
          </button>
        )}
      </div>
      <div className={`${styles.provenance} small faint`}>
        <code>{setting.key}</code>
        {setting.updatedBy !== null && (
          <span>Last changed by {setting.updatedBy} at {formatDate(setting.updatedAt)}</span>
        )}
        {RECOVERY_OWNERS.has(setting.key) && (
          <span>
            Backups this creates are listed under{" "}
            <button type="button" className="button small ghost" onClick={onOpenRecovery}>
              Recovery
            </button>
          </span>
        )}
      </div>
    </div>
  );
}
