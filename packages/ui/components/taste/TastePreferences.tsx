"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { apiJson, errorText, validationDetailsOf } from "../../lib/api";
import { asRecord } from "../../lib/values";
import { invalidateApi, useApi } from "../../lib/useApi";
import {
  canonicalGenre as canonical,
  formatGenreWeight,
  relativeGainPercent,
  type GenreWeightBounds,
} from "../../lib/taste";
import type { SettingsResponse, TasteGenreView, TasteResponse, ValidationError } from "../../lib/types";
import { ArtistPicker } from "../ArtistPicker";
import { GenrePicker, SelectedGenres } from "../GenrePicker";
import { Shell } from "../Shell";
import { ArtistDetails, useArtistInspector, type ArtistTile } from "./ArtistDetails";
import { TasteImpact } from "./TasteImpact";
import styles from "./taste.module.css";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  Field,
  Loading,
} from "../ui";

// Legacy settings responses may omit the bounds. Keep the existing limits in
// that case; current servers describe the same constraints they enforce.
const LEGACY_WEIGHT_BOUNDS = { min: 0, max: 100 };
const LEGACY_DEPTH_BOUNDS = { min: 1, max: 200 };

function boundsOf(
  settings: SettingsResponse | null,
  key: string,
  fallback: GenreWeightBounds,
): GenreWeightBounds {
  const spec = settings?.settings?.find((entry) => entry.key === key);
  return { min: spec?.min ?? fallback.min, max: spec?.max ?? fallback.max };
}

function numberInRange(text: string, { min, max }: GenreWeightBounds): number | null {
  if (text.trim() === "") return null;
  const value = Number(text);
  return Number.isFinite(value) && value >= min && value <= max ? value : null;
}

function scoreWeightsOf(settings: SettingsResponse | null): Record<string, number> {
  const raw = asRecord(settings?.values?.weights) ?? asRecord(settings?.defaults?.weights);
  const out: Record<string, number> = {};
  if (raw !== null) {
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    }
  }
  return out;
}

function scoreFloorOf(settings: SettingsResponse | null): number | null {
  const value = settings?.values?.min_score ?? settings?.defaults?.min_score;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * The staged view of the taste that will be saved.
 *
 * This mirrors the server's derivation (`activeGenres`) closely enough to show
 * a draft before it is written: map entries first, then extras, minus
 * exclusions. It is display only — the map a save sends is `weights`, and the
 * server is the authority on what is stored.
 */
function deriveActive(
  weights: Readonly<Record<string, number>>,
  extras: readonly string[],
  excludes: readonly string[],
): TasteGenreView[] {
  const out: TasteGenreView[] = [];
  const seen = new Set<string>();
  const vetoed = new Set(excludes);

  const consider = (genre: string, weight: number, origin: TasteGenreView["origin"]): void => {
    if (genre.length === 0 || seen.has(genre) || vetoed.has(genre)) return;
    seen.add(genre);
    out.push({ genre, weight, origin });
  };

  for (const [genre, weight] of Object.entries(weights)) consider(genre, weight, "default");
  for (const genre of extras) consider(genre, 1, "extra");
  return out;
}

function sameWeights(
  left: Readonly<Record<string, number>>,
  right: Readonly<Record<string, number>>,
): boolean {
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => Object.hasOwn(right, key) && right[key] === left[key]);
}

/**
 * The lookback is part of the taste view, so the page reads it from the same
 * payload the run's settings come from. Absence is `null`, not a guessed
 * default; the field is additive on the wire.
 */
function lookbackOf(taste: TasteResponse | null): number | null {
  const value = taste?.lookbackDays;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function mapOf(taste: TasteResponse, settings: SettingsResponse | null) {
  const map = new Map<string, number>();
  for (const { genre, weight, origin } of taste.genres) {
    if (origin === "default") map.set(genre, weight);
  }
  // Taste omits excluded entries. Preserve their stored weights in a whole-map
  // save and restore them if the user removes an exclusion.
  const raw = asRecord(settings?.values?.preferred_genres);
  const hasRawMap = raw !== null;
  if (raw !== null) {
    const excluded = new Set(taste.excludeGenres);
    for (const [name, weight] of Object.entries(raw)) {
      const genre = canonical(name);
      if (excluded.has(genre) && !map.has(genre) && typeof weight === "number") {
        map.set(genre, weight);
      }
    }
  }
  return { weights: Object.fromEntries(map), hasRawMap };
}

export function TastePreferences({
  tabs,
  qualityBar,
}: {
  tabs: ReactNode;
  qualityBar?: ReactNode;
}) {
  const taste = useApi<TasteResponse>("/api/taste");
  const settings = useApi<SettingsResponse>("/api/settings");

  const [seeded, setSeeded] = useState<TasteResponse | null>(null);
  const [baseMap, setBaseMap] = useState<ReturnType<typeof mapOf>>({ weights: {}, hasRawMap: false });
  const [weights, setWeights] = useState<Record<string, number>>({});
  const [weightText, setWeightText] = useState<Record<string, string>>({});
  const [extras, setExtras] = useState<string[]>([]);
  const [excludes, setExcludes] = useState<string[]>([]);
  const [topNText, setTopNText] = useState("");
  const [newExtra, setNewExtra] = useState("");
  const [newExclude, setNewExclude] = useState("");
  const [genreQuery, setGenreQuery] = useState("");
  const [showWeights, setShowWeights] = useState(false);
  const [artist, setArtist] = useState<ArtistTile | null>(null);
  const inspector = useArtistInspector(artist?.mbid ?? null);
  const [writing, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [errors, setErrors] = useState<{
    message: string;
    details: ValidationError[];
    wroteSomething: boolean;
  } | null>(null);

  // Seeded during render, like the settings page: an effect runs after the
  // commit, so a payload landing beside a keystroke would land after it and put
  // the old value back.
  if (taste.data !== null && seeded !== taste.data && !settings.loading) {
    const nextBase = mapOf(taste.data, settings.data);
    const samePreferences = seeded !== null && sameWeights(baseMap.weights, nextBase.weights)
      && seeded.extraGenres.join("\n") === taste.data.extraGenres.join("\n")
      && seeded.excludeGenres.join("\n") === taste.data.excludeGenres.join("\n")
      && seeded.genreTopN === taste.data.genreTopN;
    setSeeded(taste.data);
    setBaseMap(nextBase);
    if (!samePreferences) {
      setWeights(nextBase.weights);
      setWeightText({});
      setExtras([...taste.data.extraGenres]);
      setExcludes([...taste.data.excludeGenres]);
      setTopNText(String(taste.data.genreTopN));
    }
  }

  const busy = writing || taste.loading || settings.loading;
  const weightBounds = boundsOf(settings.data, "preferred_genres", LEGACY_WEIGHT_BOUNDS);
  const depthBounds = boundsOf(settings.data, "genre_top_n", LEGACY_DEPTH_BOUNDS);
  const scoreWeights = scoreWeightsOf(settings.data);
  const scoreFloor = scoreFloorOf(settings.data);
  const baseLookback = lookbackOf(taste.data);
  const active = deriveActive(weights, extras, excludes);
  const activeNames = new Set(active.map(({ genre }) => genre));
  const activeWeights: Record<string, number> = Object.fromEntries(
    active.map(({ genre, weight }) => [genre, weight]),
  );
  const genreTerm = canonical(genreQuery);
  const strongestGenres = active.filter(({ weight }) => weight > 0)
    .sort((left, right) => right.weight - left.weight).slice(0, 5);
  const strongestWeight = strongestGenres[0]?.weight ?? 0;
  const catalogue = (taste.data?.catalogue ?? []).map((group) => ({
    ...group, genres: group.genres.filter((genre) => genre.includes(genreTerm)),
  })).filter((group) => group.genres.length > 0);
  const invalidWeights = new Set<string>();
  for (const { genre, weight, origin } of active) {
    const text = Object.hasOwn(weightText, genre) ? (weightText[genre] ?? "") : null;
    if (text === null && origin === "extra") continue;
    if (numberInRange(text ?? String(weight), weightBounds) === null) invalidWeights.add(genre);
  }
  const excludeWeightInvalid = invalidWeights.has(canonical(newExclude));

  const topN = numberInRange(topNText, depthBounds);
  const topNOk = topN !== null && Number.isInteger(topN);
  const mapDirty = !sameWeights(weights, baseMap.weights);
  const extrasDirty = extras.join("\n") !== (seeded?.extraGenres ?? []).join("\n");
  const excludesDirty = excludes.join("\n") !== (seeded?.excludeGenres ?? []).join("\n");
  const topNDirty = topNOk && seeded !== null && topN !== seeded.genreTopN;
  const staged = [mapDirty, extrasDirty, excludesDirty, topNDirty].filter((entry) => entry).length;
  const invalid = !topNOk || invalidWeights.size > 0;

  function clearWeightText(genre: string): void {
    setWeightText((current) => {
      if (!Object.hasOwn(current, genre)) return current;
      const next = { ...current };
      delete next[genre];
      return next;
    });
  }

  function removeExtra(genre: string): void {
    if (!Object.hasOwn(weights, genre)) clearWeightText(genre);
    setExtras((current) => current.filter((entry) => entry !== genre));
  }

  function removeGenre(genre: string): void {
    clearWeightText(genre);
    setWeights((current) => {
      const next = { ...current };
      delete next[genre];
      return next;
    });
    setExtras((current) => current.filter((entry) => entry !== genre));
  }

  function toggle(genre: string): void {
    if (activeNames.has(genre)) {
      removeGenre(genre);
      return;
    }
    setExcludes((current) => current.filter((entry) => entry !== genre));
    setWeights((current) => (Object.hasOwn(current, genre) ? current : { ...current, [genre]: 1 }));
  }

  function setWeight(genre: string, text: string): void {
    setWeightText((current) => ({ ...current, [genre]: text }));
    const value = numberInRange(text, weightBounds);
    if (value === null) return;
    // Giving an extra a weight promotes it to a map entry, which is what the
    // extra list already means by "once it is given one".
    setWeights((current) => ({ ...current, [genre]: value }));
    setExtras((current) => current.filter((entry) => entry !== genre));
  }

  function addExtra(): void {
    const genre = canonical(newExtra);
    if (genre === "") return;
    setExtras((current) => (current.includes(genre) ? current : [...current, genre]));
    setNewExtra("");
  }

  function addExclude(): void {
    const genre = canonical(newExclude);
    if (genre === "" || invalidWeights.has(genre)) return;
    setExcludes((current) => (current.includes(genre) ? current : [...current, genre]));
    setNewExclude("");
  }

  async function save(): Promise<boolean> {
    if (busy || invalid || staged === 0) return false;
    setBusy(true);
    setErrors(null);
    setNotice(null);
    const written: string[] = [];
    let saved = false;

    try {
      if (mapDirty) {
        // Older responses without the hidden weights cannot safely replace
        // the whole map when any entries may have been excluded.
        const body = baseMap.hasRawMap || (seeded?.excludeGenres.length ?? 0) === 0
          ? { genres: weights }
          : {
              additions: Object.fromEntries(
                Object.entries(weights).filter(([genre, weight]) => baseMap.weights[genre] !== weight),
              ),
              removals: Object.keys(baseMap.weights).filter((genre) => !Object.hasOwn(weights, genre)),
            };
        await apiJson("/api/taste/genres", "PATCH", body);
        written.push("genre weights");
      }

      const lists: Record<string, unknown> = {};
      if (extrasDirty) lists.extraGenres = extras;
      if (excludesDirty) lists.excludeGenres = excludes;
      if (topNDirty) lists.genreTopN = topN;
      if (Object.keys(lists).length > 0) {
        await apiJson("/api/taste", "PATCH", lists);
        written.push("lists");
      }

      setNotice(`Saved ${written.join(" and ")}.`);
      settings.reload();
      taste.reload();
      saved = true;
    } catch (failure) {
      // Every write is its own request, so the page can tell the truth about
      // what did and did not land, and keeps the draft so the refused part can
      // be fixed rather than retyped.
      setErrors({
        message: errorText(failure),
        details: validationDetailsOf(failure),
        wroteSomething: written.length > 0,
      });
      if (written.length > 0) setNotice(`Saved ${written.join(" and ")}.`);
    } finally {
      if (written.length > 0) invalidateApi("/api/discover/music");
      setBusy(false);
    }
    return saved;
  }

  async function resetGenres(): Promise<void> {
    setBusy(true);
    setErrors(null);
    setNotice(null);
    try {
      await apiJson("/api/settings/preferred_genres", "DELETE", {});
      setNotice("Genre weights reset to the server default.");
      settings.reload();
      taste.reload();
      invalidateApi("/api/discover/music");
    } catch (failure) {
      setErrors({ message: errorText(failure), details: validationDetailsOf(failure), wroteSomething: false });
    } finally {
      setBusy(false);
    }
  }

  function artistsChanged(): void {
    taste.reload();
    invalidateApi("/api/discover/music");
  }

  return (
    <Shell
      title="Taste"
      subtitle="Shape what music discovery recommends."
      actions={
        <Button variant="primary" small onClick={() => void save()} disabled={busy || staged === 0 || invalid}>
          {writing ? "Saving…" : staged > 0 ? `Save preferences (${staged})` : "Save preferences"}
        </Button>
      }
    >
      {tabs}
      <div id="taste-panel" role="tabpanel" aria-labelledby="taste-tab-preferences" className={styles.workspace}>
      {taste.error !== null && <ErrorNote>{taste.error}</ErrorNote>}

      {errors !== null && (
        <ErrorNote>
          <strong>{errors.wroteSomething ? "The rest was not written." : "Nothing was written."}</strong>{" "}
          {errors.message}
          {errors.details.length > 0 && (
            <ul style={{ margin: "6px 0 0 18px" }}>
              {errors.details.map((detail) => (
                <li key={`${detail.path}-${detail.message}`}>
                  <span className="mono">{detail.path}</span> — {detail.message}
                </li>
              ))}
            </ul>
          )}
        </ErrorNote>
      )}

      {notice !== null && (
        <p className="small muted" role="status">{notice}</p>
      )}

      {taste.data === null || seeded === null ? (
        busy ? (
          <Loading />
        ) : (
          <Empty title="Taste unavailable" />
        )
      ) : (
        <>
          <section className={styles.profile} aria-label="Taste overview">
            <div className={styles.profileCopy}>
              <span className={styles.eyebrow}>MUSIC PROFILE</span>
              <h2>What shapes your discovery</h2>
              <p className="muted">Genres guide discovery. Blocked artists are rejected. Saving preferences doesn’t start a search.</p>
              {strongestGenres.length > 0 && (
                <ol className={styles.topGains} aria-label="Top preferences">
                  {strongestGenres.map(({ genre, weight }) => (
                    <li key={genre} className={styles.topGain}>
                      <span className={styles.topGainName}>{genre}</span>
                      <span className={styles.topGainTrack} aria-hidden="true">
                        <span
                          className={styles.topGainBar}
                          style={{ height: `${relativeGainPercent(weight, strongestWeight, 8)}%` }}
                        />
                      </span>
                      <span className={styles.topGainValue}>{formatGenreWeight(weight)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
            <dl className={styles.facts}>
              <div><dt className="small muted">Genres selected</dt><dd>{active.length}</dd></div>
              <div><dt className="small muted">Artists saved</dt><dd>{taste.data.seedArtists.length}</dd></div>
              <div><dt className="small muted">Artists blocked</dt><dd>{taste.data.blockedArtists.length}</dd></div>
            </dl>
          </section>

          <Card
            title="Genres"
            subtitle="Turn up the styles you love. Gain sets how strongly each genre shapes discovery."
            actions={
              <Button small variant="ghost" onClick={() => setShowWeights(!showWeights)}
                disabled={invalidWeights.size > 0} ariaExpanded={showWeights || invalidWeights.size > 0}>
                Advanced weights
              </Button>
            }
          >
            <div className="stack">
            <Field label="Search genres">
              <input className="input" type="search" value={genreQuery}
                onChange={(event) => setGenreQuery(event.target.value)} />
            </Field>
            <h3>Selected genres</h3>
            <SelectedGenres
              genres={active.filter(({ genre }) => genre.includes(genreTerm))}
              weightText={weightText}
              invalidWeights={invalidWeights}
              bounds={weightBounds}
              onWeight={setWeight}
              onRemove={removeGenre}
              disabled={busy}
                showWeights={showWeights || invalidWeights.size > 0}
            />
              {showWeights && <div className="row">
                <Button small variant="ghost" onClick={() => void resetGenres()} disabled={busy}>Reset weights</Button>
                <span className="small muted">Restores server defaults; keeps extras and exclusions.</span>
              </div>}
              <details className={styles.disclosure} open={genreTerm !== "" ? true : undefined}>
                <summary>Browse genres</summary>
                {catalogue.length > 0 ? <GenrePicker catalogue={catalogue} selected={activeNames} weights={activeWeights}
                  onToggle={toggle} disabled={busy} /> : <p className="small muted">No catalogue genres match.</p>}
              </details>
              <details className={styles.disclosure}>
                <summary>Custom genres and exclusions{excludes.length > 0 ? ` (${excludes.length} excluded)` : ""}</summary>
            <div className="grid grid-2">
              <div className="stack">
                <div className="field">
                  <label className="field-label" htmlFor="taste-extra-genre">Extra genre</label>
                  <div className={`row ${styles.genreEntry}`}>
                    <input
                      id="taste-extra-genre"
                      className="input"
                      type="text"
                      aria-describedby="taste-extra-hint"
                      placeholder="e.g. doom metal"
                      value={newExtra}
                      onChange={(event) => setNewExtra(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") addExtra();
                      }}
                      disabled={busy}
                    />
                    <Button small onClick={addExtra} disabled={busy || newExtra.trim() === ""}>
                      Add extra
                    </Button>
                  </div>
                  <span className="field-hint" id="taste-extra-hint">
                    Extras use a neutral weight (1×) until you edit it.
                  </span>
                </div>
                {extras.length === 0 ? (
                  <Empty title="No extra genres" />
                ) : (
                  <ul className={styles.genreList}>
                    {extras.map((genre) => (
                      <li key={genre} className={`row between ${styles.manualRow}`}>
                        <div className={styles.genreName}>
                          <span>{genre}</span>
                          {Object.hasOwn(weights, genre) && <Badge tone="neutral">Weighted</Badge>}
                        </div>
                        <button
                          className="button ghost small"
                          type="button"
                          aria-label={`Remove extra ${genre}`}
                          onClick={() => removeExtra(genre)}
                          disabled={busy}
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="stack">
                <div className="field">
                  <label className="field-label" htmlFor="taste-excluded-genre">Excluded genre</label>
                  <div className={`row ${styles.genreEntry}`}>
                    <input
                      id="taste-excluded-genre"
                      className="input"
                      type="text"
                      aria-describedby="taste-excluded-hint"
                      placeholder="e.g. trap"
                      value={newExclude}
                      onChange={(event) => setNewExclude(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") addExclude();
                      }}
                      disabled={busy}
                    />
                    <Button
                      small
                      onClick={addExclude}
                      disabled={busy || newExclude.trim() === "" || excludeWeightInvalid}
                    >
                      Add exclusion
                    </Button>
                  </div>
                  <span className="field-hint" id="taste-excluded-hint">
                    {excludeWeightInvalid
                      ? "Fix the weight before excluding this genre."
                      : "An exact tag exclusion overrides its weight. A release is rejected on this rule only if all its known tags are excluded."}
                  </span>
                </div>
                {excludes.length === 0 ? (
                  <Empty title="No excluded genres" />
                ) : (
                  <ul className={styles.genreList}>
                    {excludes.map((genre) => (
                      <li key={genre} className={`row between ${styles.manualRow}`}>
                        <span className={styles.genreName}>{genre}</span>
                        <button
                          className="button ghost small"
                          type="button"
                          aria-label={`Remove exclusion ${genre}`}
                          onClick={() =>
                            setExcludes((current) => current.filter((entry) => entry !== genre))
                          }
                          disabled={busy}
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
            </details>
            </div>
          </Card>

          <Card title="Artists" subtitle="Save artists you want to keep track of, or block artists you never want recommended.">
            <div className={styles.artistColumns}>
              <ArtistPicker
                role="seed"
                title="Saved artists"
                subtitle="Saved here for reference. Current discovery sources do not search these artists."
                ids={taste.data.seedArtists}
                onChanged={artistsChanged}
                onOpen={setArtist}
                portraits={inspector.images}
              />
              <ArtistPicker
                role="blocked"
                title="Blocked artists"
                subtitle="A release from a blocked artist is rejected when the artist is identified."
                ids={taste.data.blockedArtists}
                onChanged={artistsChanged}
                onOpen={setArtist}
                portraits={inspector.images}
              />
            </div>
          </Card>

          <TasteImpact
            staged={staged}
            canRunSearch={!busy && !invalid}
            savePreferences={save}
            scoreWeights={scoreWeights}
            scoreFloor={scoreFloor}
          />

          <details className={styles.disclosure}>
            <summary>Discovery limits and quality</summary>
            {qualityBar}
            <div className="grid grid-2">
              <Field
                label="Genre depth"
                hint="Titles read per genre in each run."
              >
                <input
                  className="input"
                  type="number"
                  min={depthBounds.min}
                  max={depthBounds.max}
                  aria-label="Genre depth"
                  aria-invalid={!topNOk || undefined}
                  aria-describedby={!topNOk ? "taste-depth-error" : undefined}
                  value={topNText}
                  onChange={(event) => setTopNText(event.target.value)}
                  disabled={busy}
                />
                {!topNOk && (
                  <span className="field-error" id="taste-depth-error">
                    Enter a whole number from {depthBounds.min} to {depthBounds.max}.
                  </span>
                )}
              </Field>
              <div className="field">
                <span className="field-label">Lookback</span>
                <div className="row between">
                  <span className="small">
                    {baseLookback === null ? "Unavailable" : `${baseLookback} days`}
                  </span>
                  <Link href="/settings" className="small">
                    Set in Settings
                  </Link>
                </div>
                <p className="field-hint">Shared by all media types.</p>
              </div>
            </div>
          </details>
        </>
      )}
      </div>
      {artist && <ArtistDetails tile={artist} inspector={inspector} onClose={() => setArtist(null)} />}
    </Shell>
  );
}
