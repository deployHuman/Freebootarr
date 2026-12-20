"use client";

import { useId, useMemo } from "react";
import type { ReactNode } from "react";
import { browserTimeZone } from "../../lib/timezone";
import { describedBy, FieldFrame } from "./FieldFrame";

/**
 * An IANA time zone as a picker.
 *
 * A zone name is a closed, machine-readable set, so a text box is the wrong
 * control: it invites `CET+1`, `Europe/Stockholm ` with a trailing space, and a
 * typo that the server then refuses after a round trip. The list comes from the
 * platform (`Intl.supportedValuesOf`), which is the same authority that decides
 * whether a name is formattable — a hand-written menu would be a second copy of
 * that database and would drift from it.
 *
 * The visitor's own zone is offered first and marked, because "the zone I am
 * sitting in" is the only answer most people want.
 */

const FALLBACK_ZONES: readonly string[] = [
  "UTC",
  "Europe/Stockholm",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "Europe/Helsinki",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Australia/Sydney",
  "Asia/Tokyo",
];

function allZones(): readonly string[] {
  const supportedOf = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] })
    .supportedValuesOf;
  if (typeof supportedOf === "function") {
    try {
      const zones = supportedOf("timeZone");
      if (Array.isArray(zones) && zones.length > 0) return zones;
    } catch {
      // An older runtime: fall through to the short list rather than crash.
    }
  }
  return FALLBACK_ZONES;
}

/** The offset a zone is at right now, so two adjacent names are distinguishable. */
function offsetLabel(zone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      timeZoneName: "shortOffset",
    }).formatToParts(new Date());
    return parts.find((part) => part.type === "timeZoneName")?.value ?? "";
  } catch {
    return "";
  }
}

export interface TimeZoneFieldProps {
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  error?: string | null;
  hint?: string | null;
}

export function TimeZoneField({
  label,
  value,
  onChange,
  disabled = false,
  error = null,
  hint = null,
}: TimeZoneFieldProps) {
  const id = useId();
  const detected = useMemo(browserTimeZone, []);
  const zones = useMemo(() => {
    const list = allZones();
    const pinned: string[] = [];
    if (detected !== null) pinned.push(detected);
    // A stored value that this runtime no longer lists must stay selectable, or
    // opening the page would look like the setting had been cleared.
    if (value.length > 0 && !list.includes(value) && !pinned.includes(value)) pinned.push(value);
    return [...pinned, ...list.filter((zone) => !pinned.includes(zone))];
  }, [detected, value]);

  const current = offsetLabel(value);
  const shownHint =
    hint ?? (detected !== null && value === detected ? "The zone this browser reports." : null);

  return (
    <FieldFrame id={id} label={label} hint={shownHint} error={error}>
      <div className="field-inline">
        <select
          id={id}
          className="select"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          aria-describedby={describedBy(id, shownHint, error)}
        >
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zone}
              {zone === detected ? " (your zone)" : ""}
            </option>
          ))}
        </select>
        {current.length > 0 && <span className="field-hint mono">{current}</span>}
      </div>
    </FieldFrame>
  );
}
