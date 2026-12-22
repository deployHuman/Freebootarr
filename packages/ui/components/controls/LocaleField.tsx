"use client";

import { useId, useMemo } from "react";
import type { ReactNode } from "react";
import type { DiscoverOptionsResponse } from "../../lib/types";
import { useSharedApi } from "../../lib/useApi";
import {
  BROWSER_SUGGESTION_SUFFIX,
  LOCALE_EMPTY_LABEL,
  LOCALE_KINDS,
  LOCALE_OPTIONS_ROUTE,
  LOCALE_OPTIONS_TTL_MS,
  browserLocaleSuggestion,
  localeDisplayName,
  localeOptionLabel,
  type LocaleKind,
} from "../../lib/locale";
import { describedBy, FieldFrame } from "./FieldFrame";

export interface LocaleFieldProps {
  label: ReactNode;
  kind: LocaleKind;
  value: string;
  onChange: (value: string) => void;
  allowEmpty?: boolean;
  disabled?: boolean;
  error?: string | null;
  hint?: string | null;
}

interface PickerOption {
  readonly value: string;
  readonly label: string;
}

/**
 * A closed locale picker whose vocabulary comes from the server.
 *
 * The browser's own locale is pinned as a suggestion, never selected behind
 * the operator's back. A stored value the current list does not name stays
 * selectable so opening the page never looks like the setting was cleared.
 */
export function LocaleField({
  label,
  kind,
  value,
  onChange,
  allowEmpty = false,
  disabled = false,
  error = null,
  hint = null,
}: LocaleFieldProps) {
  const id = useId();
  const answer = useSharedApi<DiscoverOptionsResponse>(LOCALE_OPTIONS_ROUTE, {
    ttlMs: LOCALE_OPTIONS_TTL_MS,
  });
  const suggestion = useMemo(browserLocaleSuggestion, []);
  const catalogue = kind === LOCALE_KINDS.region ? answer.data?.regions : answer.data?.languages;
  const suggested = kind === LOCALE_KINDS.region ? suggestion.region : suggestion.language;

  const names = new Map<string, string>();
  for (const option of catalogue ?? []) names.set(option.code, option.name);
  if (value.length > 0 && !names.has(value)) names.set(value, localeDisplayName(kind, value));
  if (suggested !== null && suggested.length > 0 && !names.has(suggested)) {
    names.set(suggested, localeDisplayName(kind, suggested));
  }

  const sorted = [...names.entries()]
    .map(([code, name]) => ({ code, label: localeOptionLabel(kind, code, name) }))
    .sort((left, right) => left.label.localeCompare(right.label) || left.code.localeCompare(right.code));

  const options: PickerOption[] = [];
  if (allowEmpty) options.push({ value: "", label: LOCALE_EMPTY_LABEL });
  const suggestionLabel =
    suggested === null || suggested.length === 0
      ? null
      : localeOptionLabel(kind, suggested, names.get(suggested));
  if (suggested !== null && suggestionLabel !== null) {
    options.push({
      value: suggested,
      label: suggestionLabel + BROWSER_SUGGESTION_SUFFIX,
    });
  }
  for (const option of sorted) {
    if (option.code === suggested) continue;
    options.push({ value: option.code, label: option.label });
  }
  const browserHint =
    suggestionLabel !== null && suggested !== value ? `Your browser locale suggests ${suggestionLabel}.` : null;
  const loadHint = answer.error !== null ? "The full list could not be loaded." : null;
  const shownHint = [hint, browserHint, loadHint]
    .filter((part): part is string => part !== null && part.length > 0)
    .join(" · ") || null;

  return (
    <FieldFrame id={id} label={label} hint={shownHint} error={error}>
      <select
        id={id}
        className="select"
        value={value}
        aria-describedby={describedBy(id, shownHint, error)}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </FieldFrame>
  );
}
