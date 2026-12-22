"use client";

/**
 * Settings → Music → Taste & radio (Radio evidence): the source-aware station picker.
 *
 * `radio.stations` stores source-qualified references ("sr:164",
 * "radio-browser:<uuid>") and `radio.station_labels` stores the last known
 * display name per reference so a selected station still renders if its
 * directory is unreachable. Directory-only sources are visible but cannot be
 * added: their stations would not contribute play evidence.
 */

import { useId, useState } from "react";
import { useApi } from "../../lib/useApi";
import { useDebouncedValue } from "../../lib/useDebouncedValue";
import { originText, type RadioLocaleSuggestion } from "../../lib/radio";
import { asRecord } from "../../lib/values";
import type {
  RadioResolveResponse,
  RadioSourceSummary,
  RadioSourcesResponse,
  RadioStation,
  RadioStationsResponse,
} from "../../lib/types";
import { Badge, Button } from "../ui";
import { FieldFrame } from "../controls/FieldFrame";
import styles from "./settings.module.css";

export interface RadioStationsPanelProps {
  stations: unknown;
  labels: unknown;
  defaults?: {
    stations: unknown;
    labels: unknown;
  };
  locale: RadioLocaleSuggestion;
  onChange: (stations: string[], labels: Record<string, string>) => void;
  onReset?: () => void;
  canReset?: boolean;
  disabled?: boolean;
  error?: string | null;
}

function asStationRefs(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const refs: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim().length > 0 && !refs.includes(item)) {
      refs.push(item);
    }
  }
  return refs;
}

function asLabels(value: unknown): Record<string, string> {
  const record = asRecord(value);
  if (record === null) return {};
  const labels: Record<string, string> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry === "string" && entry.trim().length > 0) labels[key] = entry;
  }
  return labels;
}

function sourcesById(sources: readonly RadioSourceSummary[]): Map<string, RadioSourceSummary> {
  return new Map(sources.map((source) => [source.id, source]));
}

function stationMeta(station: RadioStation): string {
  return [station.country, station.language, station.type, station.tags.slice(0, 3).join(", ")]
    .filter((part) => part.length > 0)
    .join(" · ");
}

function coversLocale(source: RadioSourceSummary, country: string): boolean {
  return (
    source.countries.length === 0 ||
    country.length === 0 ||
    source.countries.includes(country)
  );
}

function preferredSource(
  sources: readonly RadioSourceSummary[],
  country: string,
): RadioSourceSummary | undefined {
  const covering = sources.filter((source) => coversLocale(source, country));
  return (
    covering.find((source) => source.evidence) ??
    sources.find((source) => source.evidence) ??
    covering[0] ??
    sources[0]
  );
}

export function RadioStationsPanel({
  stations: stationsValue,
  labels: labelsValue,
  defaults,
  locale,
  onChange,
  onReset,
  canReset = false,
  disabled = false,
  error = null,
}: RadioStationsPanelProps) {
  const id = useId();
  const stationRefs = asStationRefs(stationsValue);
  const labels = asLabels(labelsValue);
  const [sourceChoice, setSourceChoice] = useState("");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 300);
  const [localError, setLocalError] = useState<string | null>(null);

  const sourceAnswer = useApi<RadioSourcesResponse>("/api/radio/sources");
  const sources = sourceAnswer.data?.sources ?? [];
  const byId = sourcesById(sources);
  const activeSource = byId.get(sourceChoice) ?? preferredSource(sources, locale.country);

  const resolvePath =
    stationRefs.length === 0
      ? null
      : `/api/radio/resolve?refs=${encodeURIComponent(stationRefs.join(","))}`;
  const resolvedAnswer = useApi<RadioResolveResponse>(resolvePath);
  const resolved = new Map<string, RadioStation>();
  for (const station of resolvedAnswer.data?.stations ?? []) resolved.set(station.ref, station);

  const query = debouncedSearch.trim();
  const sourceCoversLocale =
    activeSource === undefined || coversLocale(activeSource, locale.country);
  const stationParams = new URLSearchParams();
  if (activeSource !== undefined) stationParams.set("source", activeSource.id);
  if (query.length > 0) {
    // A search for a station by name should not be hidden by the suggested
    // locale: Din Gata is in Sweden even when the browser is in the US.
    stationParams.set("q", query);
  } else if (sourceCoversLocale) {
    if (locale.country.length > 0) stationParams.set("country", locale.country);
    if (locale.language.length > 0) stationParams.set("language", locale.language);
  }
  const stationsPath =
    activeSource !== undefined && activeSource.catalogue
      ? `/api/radio/stations?${stationParams.toString()}`
      : null;
  const resultsAnswer = useApi<RadioStationsResponse>(stationsPath);
  const results = resultsAnswer.data?.stations ?? [];
  const byRef = new Map<string, RadioStation>();
  for (const station of results) byRef.set(station.ref, station);
  for (const [ref, station] of resolved) byRef.set(ref, station);

  const defaultsStations = asStationRefs(defaults?.stations);
  const defaultsLabels = asLabels(defaults?.labels);
  const shownError = error ?? localError;

  function labelsFor(nextStations: readonly string[]): Record<string, string> {
    const next: Record<string, string> = {};
    for (const ref of nextStations) {
      const station = byRef.get(ref);
      next[ref] = station?.name ?? labels[ref] ?? ref;
    }
    return next;
  }

  function addStation(station: RadioStation): void {
    if (stationRefs.includes(station.ref)) {
      setLocalError(`${station.name} is already selected.`);
      return;
    }
    setLocalError(null);
    onChange([...stationRefs, station.ref], labelsFor([...stationRefs, station.ref]));
  }

  function removeStation(ref: string): void {
    setLocalError(null);
    const next = stationRefs.filter((entry) => entry !== ref);
    onChange(next, labelsFor(next));
  }

  const sourceWarning =
    activeSource !== undefined && !activeSource.evidence
      ? `${activeSource.label} is a station directory without play history, so its stations cannot contribute radio evidence until an evidence adapter exists.`
      : null;
  const localeHint =
    activeSource !== undefined && !sourceCoversLocale
      ? ` ${activeSource.label} does not cover ${locale.country}, so its full catalogue is shown without that country filter; searching by name also ignores the suggested locale.`
      : "";

  return (
    <FieldFrame
      id={id}
      label="Radio stations"
      hint={`Stations whose airplay counts as discovery evidence. Looking up stations for ${locale.country || "any country"} / ${locale.language || "any language"} — country from ${originText(locale.countryOrigin)}, language from ${originText(locale.languageOrigin)}. Change the Radio country and Radio language rows below to adjust the suggestion.${localeHint}`}
      error={shownError}
      group
      className={styles.radioPanel}
    >
      {stationRefs.length === 0 ? (
        <span className="field-hint">No stations selected; radio evidence is off.</span>
      ) : (
        <ul className={styles.radioStations} aria-label="Selected radio stations">
          {stationRefs.map((ref) => {
            const station = resolved.get(ref);
            const source = byId.get(station?.source ?? ref.split(":", 1)[0] ?? "");
            const name = station?.name ?? labels[ref] ?? ref;
            const meta = station === undefined ? "" : stationMeta(station);
            return (
              <li key={ref} className={styles.radioStation}>
                <div>
                  <span className={styles.radioStationName}>{name}</span>
                  <span className="mono small faint"> · {ref}</span>
                  {source !== undefined && (
                    <span className="small faint"> · {source.label}</span>
                  )}
                  {source !== undefined && !source.evidence && (
                    <span className="small faint"> · no play history</span>
                  )}
                  {meta.length > 0 && <span className="small faint"> · {meta}</span>}
                </div>
                <Button
                  small
                  variant="ghost"
                  onClick={() => removeStation(ref)}
                  disabled={disabled}
                  ariaLabel={`Remove ${name}`}
                >
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {sourceAnswer.loading && sourceAnswer.data === null && (
        <span className="small faint" role="status">
          Loading radio sources…
        </span>
      )}
      {sourceAnswer.error !== null && (
        <span className="field-hint" style={{ color: "var(--amber)" }}>
          Radio sources could not be loaded: {sourceAnswer.error}
        </span>
      )}
      {resolvedAnswer.error !== null && (
        <span className="field-hint" style={{ color: "var(--amber)" }}>
          Selected station details could not be refreshed: {resolvedAnswer.error}
        </span>
      )}

      {sources.length > 0 && (
        <>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-source`}>
              Station directory
            </label>
            <select
              id={`${id}-source`}
              className="select"
              value={activeSource?.id ?? ""}
              disabled={disabled || sources.length === 0}
              onChange={(event) => {
                setSourceChoice(event.target.value);
                setLocalError(null);
              }}
            >
              {sources.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.label}
                  {source.evidence ? " — play history" : " — directory only"}
                  {source.countries.length > 0 ? ` (${source.countries.join(", ")})` : ""}
                </option>
              ))}
            </select>
            {sourceWarning !== null && (
              <span className="field-hint" style={{ color: "var(--amber)" }}>
                {sourceWarning}
              </span>
            )}
          </div>

          <div className="field">
            <label className="field-label" htmlFor={`${id}-search`}>
              Search stations
            </label>
            <input
              id={`${id}-search`}
              className="input"
              type="search"
              placeholder="Station name, e.g. P3"
              value={search}
              disabled={disabled}
              onChange={(event) => {
                setSearch(event.target.value);
                setLocalError(null);
              }}
            />
          </div>

          {resultsAnswer.loading && resultsAnswer.data === null && (
            <span className="small faint" role="status">
              Searching stations…
            </span>
          )}
          {resultsAnswer.error !== null && (
            <span className="field-hint" style={{ color: "var(--amber)" }}>
              Station directory unavailable: {resultsAnswer.error}
            </span>
          )}
          {resultsAnswer.data !== null && results.length === 0 && (
            <span className="field-hint">No station matched this search.</span>
          )}
          {results.length > 0 && (
            <ul className={styles.radioStations} aria-label="Station directory results">
              {results.map((station) => {
                const stored = stationRefs.includes(station.ref);
                const canAdd = !stored && activeSource?.evidence === true;
                const meta = stationMeta(station);
                return (
                  <li key={station.ref} className={styles.radioStation}>
                    <div>
                      <span className={styles.radioStationName}>{station.name}</span>
                      <span className="mono small faint"> · {station.id}</span>
                      {meta.length > 0 && <span className="small faint"> · {meta}</span>}
                    </div>
                    {stored ? (
                      <Badge tone="neutral">Selected</Badge>
                    ) : (
                      <Button
                        small
                        onClick={() => addStation(station)}
                        disabled={disabled || !canAdd}
                        title={
                          canAdd
                            ? undefined
                            : `${activeSource?.label ?? "This source"} has no play-history adapter`
                        }
                      >
                        Add
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      <div className="row between" style={{ alignItems: "center", gap: 8 }}>
        <span className="small muted">
          {defaultsStations.length === 0
            ? "Default: no stations"
            : `Default: ${defaultsStations
                .map((ref) => defaultsLabels[ref] ?? ref)
                .join(", ")}`}
        </span>
        {canReset && onReset !== undefined && (
          <Button small variant="ghost" onClick={onReset} disabled={disabled}>
            Reset stations
          </Button>
        )}
      </div>
      <div className={`${styles.provenance} small faint`}>
        <code>radio.stations</code> · <code>radio.station_labels</code>
      </div>
    </FieldFrame>
  );
}
