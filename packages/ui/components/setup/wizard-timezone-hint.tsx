"use client";

import Link from "next/link";
import { TIMEZONE_SETTINGS_LINK } from "./wizard-model";
import type { SetupWizardState } from "./wizard-state";

export function TimezoneHint({ state }: { state: SetupWizardState }) {
  const {
    firstRun,
    welcome,
    timezoneEntry,
    timezoneValue,
    detectedZone,
    storedTimezoneOverride,
    timezoneStatus,
  } = state;
  if (!(firstRun && welcome && timezoneEntry !== undefined && timezoneValue !== null &&
    detectedZone !== null)) {
    return null;
  }
  return (
    <p className="setup-hint setup-timezone" role="status" data-testid="setup-timezone">
      {storedTimezoneOverride !== null ? (
        <>
          Display time zone: <strong>{storedTimezoneOverride}</strong>.{" "}
          <Link href={TIMEZONE_SETTINGS_LINK}>Change in Settings</Link>.
        </>
      ) : timezoneStatus?.state === "saving" ? (
        <>Setting the display time zone to <strong>{detectedZone}</strong> from this browser…</>
      ) : timezoneStatus?.state === "saved" ? (
        <>
          Display time zone set to <strong>{timezoneStatus.zone}</strong> from this browser.{" "}
          <Link href={TIMEZONE_SETTINGS_LINK}>Change in Settings</Link>.
        </>
      ) : timezoneStatus?.state === "error" ? (
        <>
          Could not set the display time zone from this browser: {timezoneStatus.message}.{" "}
          <Link href={TIMEZONE_SETTINGS_LINK}>Set it in Settings</Link>.
        </>
      ) : (
        <>
          Display time zone: <strong>{timezoneValue}</strong>.{" "}
          <Link href={TIMEZONE_SETTINGS_LINK}>Change in Settings</Link>.
        </>
      )}
    </p>
  );
}
