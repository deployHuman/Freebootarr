"use client";

import { useId } from "react";
import type { GenreCatalogueGroup, TasteGenreView } from "../lib/types";
import {
  formatGenreWeight,
  relativeGainPercent,
  type GenreWeightBounds,
} from "../lib/taste";
import { Empty } from "./ui";
import { GenreKnob } from "./taste/GenreKnob";
import styles from "./taste/taste.module.css";

export function GenrePicker({
  catalogue,
  selected,
  weights,
  onToggle,
  disabled,
}: {
  catalogue: readonly GenreCatalogueGroup[];
  selected: ReadonlySet<string>;
  weights: Readonly<Record<string, number>>;
  onToggle: (genre: string) => void;
  disabled: boolean;
}) {
  const strongestWeight = Math.max(0, ...Object.values(weights));
  return (
    <div className={styles.genreGroups}>
      {catalogue.map((group) => (
        <fieldset key={group.id} className={styles.genreGroup} disabled={disabled}>
          <legend className="field-label">{group.label}</legend>
          <div className={styles.genreOptions}>
            {group.genres.map((genre) => {
              const isSelected = selected.has(genre);
              const weight = isSelected ? weights[genre] : undefined;
              const gain = weight === undefined ? 0 : relativeGainPercent(weight, strongestWeight, 8);
              return (
                <label
                  key={genre}
                  className={
                    isSelected ? `${styles.genreOption} ${styles.genreOptionSelected}` : styles.genreOption
                  }
                  title={weight !== undefined ? `${genre} — ${formatGenreWeight(weight)} relative gain` : undefined}
                >
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => onToggle(genre)}
                  />
                  <span>{genre}</span>
                  {weight !== undefined && (
                    <span className={styles.genreOptionMeter} aria-hidden="true">
                      <span
                        className={styles.genreOptionBar}
                        style={{ height: `${gain}%` }}
                        data-gain={String(weight)}
                      />
                    </span>
                  )}
                </label>
              );
            })}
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
      <p className="small muted">
        Gain is relative — the loudest genre sets the scale. Drag up or down, scroll, or use
        arrow keys. Double-click resets to 1×; 0× mutes.
      </p>
      <ul className={styles.knobGrid} aria-label="Genre gain knobs">
        {genres.map(({ genre, weight, origin }) => (
          <li key={genre} className={styles.knobTile}>
            <GenreKnob
              genre={genre}
              weight={weight}
              origin={origin}
              bounds={bounds}
              disabled={disabled}
              onWeight={onWeight}
              onRemove={onRemove}
            />
          </li>
        ))}
      </ul>
      {showWeights && (
        <div className={styles.advanced}>
          <p className="small muted" id={hintId}>1× is neutral. Weights can range from {range}.</p>
          <ul className={styles.advancedList}>
            {genres.map(({ genre, weight }, index) => {
              const invalid = invalidWeights.has(genre);
              const errorId = `${id}-weight-error-${index}`;
              return (
                <li key={genre} className={styles.advancedRow}>
                  <label className={`field ${styles.advancedField}`}>
                    <span className="field-label">{genre}</span>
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
                  </label>
                  {invalid && (
                    <p id={errorId} className="field-error">Enter a weight from {range}.</p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
