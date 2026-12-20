"use client";

import { useId, useState } from "react";
import type { ReactNode } from "react";
import { ARTIST_SEARCH_DEBOUNCE_MS, ARTIST_SEARCH_MIN_CHARS } from "../../lib/taste";
import { useApi } from "../../lib/useApi";
import { useDebouncedValue } from "../../lib/useDebouncedValue";
import type { TasteArtistsResponse } from "../../lib/types";
import { Badge, Button, ErrorNote, Loading } from "../ui";
import { describedBy, FieldFrame } from "./FieldFrame";
import { isCanonicalMbid, MBID_PATTERN, normalizeMbid } from "./mbid";

export interface MbidListEditorProps {
  label: ReactNode;
  ids: readonly string[];
  onChange: (ids: string[]) => void;
  minItems?: number | null;
  disabled?: boolean;
  error?: string | null;
  hint?: string | null;
}

/**
 * A list of MusicBrainz ids, added by name lookup or by a pasted id.
 *
 * The lookup only supplies names; the stored identity is always the id. A
 * provider that is not configured answers with a reason, and the paste field
 * stays available because an id does not need a name to be stored. Edits
 * return the whole array and never write: the page saves, as with every
 * setting.
 */
export function MbidListEditor({
  label,
  ids,
  onChange,
  minItems = null,
  disabled = false,
  error = null,
  hint = null,
}: MbidListEditorProps) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [pasted, setPasted] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  const trimmed = query.trim();
  const debounced = useDebouncedValue(trimmed, ARTIST_SEARCH_DEBOUNCE_MS);
  const activeQuery = trimmed === "" ? "" : debounced.trim();
  const search = useApi<TasteArtistsResponse>(
    activeQuery.length >= ARTIST_SEARCH_MIN_CHARS
      ? `/api/taste/artists?q=${encodeURIComponent(activeQuery)}`
      : null,
  );
  const resolved = useApi<TasteArtistsResponse>(
    ids.length === 0
      ? null
      : `/api/taste/artists?mbids=${ids.map((entry) => encodeURIComponent(entry)).join(",")}`,
  );

  const byMbid = new Map<string, string | null>();
  for (const artist of resolved.data?.artists ?? []) {
    byMbid.set(artist.mbid.toLowerCase(), artist.name);
  }

  const required = Math.max(0, minItems ?? 0);
  const canRemove = ids.length > required;
  const itemError =
    ids.length < required
      ? `At least ${required} ${required === 1 ? "artist is" : "artists are"} required.`
      : null;
  const shownError = error ?? localError ?? itemError;

  function add(raw: string): void {
    const candidate = normalizeMbid(raw);
    if (!isCanonicalMbid(candidate)) {
      setLocalError(`“${raw.trim()}” is not a canonical MusicBrainz id.`);
      return;
    }
    if (ids.some((entry) => entry.toLowerCase() === candidate)) {
      setLocalError(`${candidate} is already in the list.`);
      return;
    }
    setLocalError(null);
    setQuery("");
    setPasted("");
    onChange([...ids, candidate]);
  }

  function remove(entry: string): void {
    if (!canRemove) return;
    setLocalError(null);
    onChange(ids.filter((current) => current !== entry));
  }

  const lookupUnavailable = search.data?.unavailable;
  const resolveUnavailable = resolved.data?.unavailable;

  return (
    <FieldFrame id={id} label={label} hint={hint} error={shownError} group>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-search`}>
          Search by name
        </label>
        <input
          id={`${id}-search`}
          className="input"
          type="search"
          placeholder={`At least ${ARTIST_SEARCH_MIN_CHARS} characters`}
          value={query}
          disabled={disabled}
          aria-describedby={describedBy(id, hint, shownError)}
          onChange={(event) => setQuery(event.target.value)}
        />
        <span className="field-hint">
          The result is a MusicBrainz id; the name beside it is only display.
        </span>
      </div>

      {lookupUnavailable !== undefined && (
        <span className="field-hint" style={{ color: "var(--amber)" }}>
          The artist lookup is unavailable: {lookupUnavailable}. Paste an id below instead — no
          name is guessed here.
        </span>
      )}

      {trimmed.length > 0 && trimmed.length < ARTIST_SEARCH_MIN_CHARS && (
        <span className="field-hint">
          Type at least {ARTIST_SEARCH_MIN_CHARS} characters to search.
        </span>
      )}

      {activeQuery.length >= ARTIST_SEARCH_MIN_CHARS && lookupUnavailable === undefined && (
        search.loading ? (
          <Loading label="Searching" />
        ) : search.error !== null ? (
          <ErrorNote>{search.error}</ErrorNote>
        ) : search.data !== null && search.data.artists.length === 0 ? (
          <span className="field-hint">No artist matched “{activeQuery}”.</span>
        ) : (
          <ul className="stack" style={{ listStyle: "none", margin: 0, padding: 0, gap: 6 }}>
            {(search.data?.artists ?? []).map((artist) => {
              const stored = ids.some(
                (entry) => entry.toLowerCase() === artist.mbid.toLowerCase(),
              );
              return (
                <li
                  key={artist.mbid}
                  className="row between"
                  style={{ alignItems: "flex-start", gap: 12 }}
                >
                  <div>
                    <div>{artist.name ?? artist.mbid}</div>
                    <div className="mono small faint">{artist.mbid}</div>
                  </div>
                  {stored ? (
                    <Badge tone="neutral">stored</Badge>
                  ) : (
                    <Button
                      small
                      onClick={() => add(artist.mbid)}
                      disabled={disabled}
                    >
                      Add {artist.name ?? artist.mbid}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )
      )}

      <div className="field">
        <label className="field-label" htmlFor={`${id}-mbid`}>
          Add by MBID
        </label>
        <div className="row" style={{ alignItems: "stretch" }}>
          <input
            id={`${id}-mbid`}
            className="input"
            type="text"
            pattern={MBID_PATTERN}
            title="8-4-4-4-12 hex MusicBrainz id"
            placeholder="8-4-4-4-12 hex MusicBrainz id"
            value={pasted}
            disabled={disabled}
            aria-describedby={describedBy(id, hint, shownError)}
            onChange={(event) => setPasted(event.target.value)}
          />
          <Button
            small
            onClick={() => add(pasted)}
            disabled={disabled || pasted.trim() === ""}
          >
            Add id
          </Button>
        </div>
        <span className="field-hint">
          The canonical id shape only; a provider outage does not block this path.
        </span>
      </div>

      {resolveUnavailable !== undefined && (
        <span className="field-hint" style={{ color: "var(--amber)" }}>
          Names cannot be resolved: {resolveUnavailable}. The ids below are stored and will be
          shown by name as soon as a provider is configured.
        </span>
      )}

      {resolved.error !== null && (
        <span className="field-hint" style={{ color: "var(--amber)" }}>
          The name lookup failed: {resolved.error}. The stored ids are still shown, because an id
          is the identity and a name is only display.
        </span>
      )}

      <div className="field">
        <span className="field-label">
          {ids.length === 0 ? "No ids stored" : `${ids.length} stored`}
        </span>
        {ids.length > 0 && (
          <ul className="chips" aria-labelledby={`${id}-label`}>
            {ids.map((entry) => {
              const name = byMbid.get(entry.toLowerCase()) ?? null;
              return (
                <li key={entry} className="chip" data-mbid={entry}>
                  <span title={entry}>{name ?? entry}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${name ?? entry}`}
                    title={canRemove ? undefined : `At least ${required} required`}
                    disabled={disabled || !canRemove}
                    onClick={() => remove(entry)}
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </FieldFrame>
  );
}
