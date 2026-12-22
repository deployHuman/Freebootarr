"use client";

import Link from "next/link";
import type { SettingsDescription, ValidationError } from "../../../lib/types";
import { Button, ErrorNote, WarningNote } from "../../ui";
import { settingLabel } from "../settings-page-model";
import styles from "../settings.module.css";

export function SettingsNotices({
  disabledScope,
  message,
  errors,
  settingsError,
  showingAccessOnly,
  hiddenInvalid,
  firstHiddenInvalid,
  onShowInvalid,
}: {
  disabledScope: string | null;
  message: string | null;
  errors: readonly ValidationError[];
  settingsError: string | null;
  showingAccessOnly: boolean;
  hiddenInvalid: readonly SettingsDescription[];
  firstHiddenInvalid: SettingsDescription | undefined;
  onShowInvalid: () => void;
}) {
  return (
    <>
      {disabledScope !== null && (
        <WarningNote title={`${disabledScope} is not enabled`}>
          Enable this media type in <Link href="/setup">Setup</Link> or Settings → {disabledScope} →
          Library &amp; quality before opening its settings.
        </WarningNote>
      )}

      {message !== null && (
        <div className={`${styles.success} card`} role="status">
          <div className="card-body small">{message}</div>
        </div>
      )}

      {errors.length > 0 && (
        <ErrorNote>
          <strong>Nothing was written.</strong> These values need attention:
          <ul style={{ margin: "6px 0 0 18px" }}>
            {errors.map((error, index) => (
              <li key={`${error.path}-${index}`}>
                <span className="mono">{error.path}</span> — {error.message}
              </li>
            ))}
          </ul>
        </ErrorNote>
      )}

      {settingsError !== null && !showingAccessOnly && <ErrorNote>{settingsError}</ErrorNote>}

      {hiddenInvalid.length > 0 && (
        <ErrorNote>
          {hiddenInvalid.length === 1
            ? "One setting outside this view needs attention before you can save."
            : `${hiddenInvalid.length} settings outside this view need attention before you can save.`}
          {firstHiddenInvalid !== undefined && (
            <Button small variant="ghost" onClick={onShowInvalid}>
              Show {settingLabel(firstHiddenInvalid)}
            </Button>
          )}
        </ErrorNote>
      )}
    </>
  );
}
