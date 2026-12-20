"use client";

import { useId } from "react";
import type { GenreCatalogueGroup, TasteGenreView } from "../lib/types";
import { Badge, Empty } from "./ui";

export interface GenreWeightBounds {
  min: number;
  max: number;
}

export function GenrePicker({
  catalogue,
  selected,
  onToggle,
  disabled,
}: {
  catalogue: readonly GenreCatalogueGroup[];
  selected: ReadonlySet<string>;
  onToggle: (genre: string) => void;
  disabled: boolean;
}) {
  return (
    <div className="taste-genre-groups">
      {catalogue.map((group) => (
        <fieldset key={group.id} className="taste-genre-group" disabled={disabled}>
          <legend className="field-label">{group.label}</legend>
          <div className="taste-genre-options">
            {group.genres.map((genre) => (
              <label key={genre} className="taste-genre-option">
                <input
                  type="checkbox"
                  checked={selected.has(genre)}
                  onChange={() => onToggle(genre)}
                />
                <span>{genre}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ))}
    </div>
  );
}

export function SelectedGenres({
  genres,
  weightText,
  invalidWeights,
  bounds,
  onWeight,
  onRemove,
  disabled,
  showWeights,
}: {
  genres: readonly TasteGenreView[];
  weightText: Readonly<Record<string, string>>;
  invalidWeights: ReadonlySet<string>;
  bounds: GenreWeightBounds;
  onWeight: (genre: string, text: string) => void;
  onRemove: (genre: string) => void;
  disabled: boolean;
  showWeights: boolean;
}) {
  const id = useId();
  if (genres.length === 0) {
    return <Empty title="No genres selected">Choose from Browse genres or add an extra.</Empty>;
  }

  const range = `${bounds.min} to ${bounds.max}`;
  const hintId = `${id}-weight-hint`;
  return (
    <div className="stack">
      {showWeights && <p className="small muted" id={hintId}>1× is neutral. Weights can range from {range}.</p>}
      <ul className="taste-genre-list">
        {genres.map(({ genre, weight, origin }, index) => {
          const invalid = invalidWeights.has(genre);
          const errorId = `${id}-weight-error-${index}`;
          return (
            <li key={genre} className="taste-genre-row">
              <div className="taste-genre-name">
                <span>{genre}</span>
                {!showWeights && <Badge tone={weight > 1 ? "ready" : "neutral"}>{weight}×</Badge>}
                {origin === "extra" && <Badge tone="neutral">Extra</Badge>}
              </div>
              {showWeights && <label className="field taste-genre-weight">
                <span className="field-label">Weight</span>
                <input
                  type="number"
                  className="input"
                  min={bounds.min}
                  max={bounds.max}
                  step="any"
                  required
                  aria-label={`Weight for ${genre}`}
                  aria-invalid={invalid || undefined}
                  aria-describedby={invalid ? `${errorId} ${hintId}` : hintId}
                  value={Object.hasOwn(weightText, genre) ? weightText[genre] : String(weight)}
                  onChange={(event) => onWeight(genre, event.target.value)}
                  disabled={disabled}
                />
              </label>}
              <button
                type="button"
                className="button ghost small taste-genre-remove"
                aria-label={`Remove ${genre}`}
                onClick={() => onRemove(genre)}
                disabled={disabled}
              >
                Remove
              </button>
              {invalid && (
                <p id={errorId} className="field-error taste-genre-error">
                  Enter a weight from {range}.
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
