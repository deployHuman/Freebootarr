"use client";

import { useApi } from "../../lib/useApi";
import type { Decision, DiscoverTitleDetails } from "../../lib/types";
import { Badge, WarningNote } from "../ui";
import styles from "./discover.module.css";
import type { WantedItem } from "./wanted-types";
import { wantedReasonText } from "./wanted-model";

const FEATURED_CAST = 6;

function CastList({ credits }: { credits: DiscoverTitleDetails["cast"] }) {
  return <ul className={styles.cast}>{credits.map(({ name, character }, index) => (
    <li key={`${name}-${index}`}><strong>{name}</strong>{character && <span className="small muted">{character}</span>}</li>
  ))}</ul>;
}

export function ScreenDetails({
  catalogKey, fallback,
}: {
  catalogKey: string;
  fallback?: { overview: string | null; genres: readonly string[] };
}) {
  const { data, error, loading } = useApi<DiscoverTitleDetails>(
    `/api/discover/details?${new URLSearchParams({ catalogKey })}`,
  );
  const overview = data?.overview ?? fallback?.overview;
  const genres = data?.genres.length ? data.genres : fallback?.genres ?? [];
  const cast = data?.cast ?? [];
  const imdb = data?.imdbId;
  const duration = data?.runtimeMinutes;
  const year = data?.year;
  const ratings = data?.ratings ?? [];
  return (
    <section className={`${styles.titleDetails} stack`} aria-label="Title details">
      {(year != null || duration != null) && (
        <p className="small muted">{[year, duration == null ? null : `${duration} min`].filter((value) => value !== null && value !== undefined).join(" · ")}</p>
      )}
      {genres.length > 0 && <div className="chip-row" role="group" aria-label="Genres">
        {genres.map((genre) => <Badge key={genre} tone="neutral">{genre}</Badge>)}
      </div>}
      {overview && <p>{overview}</p>}
      {(ratings.length > 0 || imdb) && (
        <div>
          <h3>Ratings</h3>
          {ratings.length > 0 && <dl className={styles.ratings}>
            {ratings.map(({ source, value, scale }) => (
              <div key={source}>
                <dt className="small muted">{source}</dt>
                <dd>{value}{source === "Rotten Tomatoes" ? "%" : ` / ${scale}`}</dd>
              </div>
            ))}
          </dl>}
          {imdb && <a href={`https://www.imdb.com/title/${imdb}/`} target="_blank" rel="noreferrer">View on IMDb</a>}
          {ratings.some(({ source }) => source !== "TMDB") && <p className="small muted">Additional ratings via OMDb.</p>}
        </div>
      )}
      {cast.length > 0 && (
        <div>
          <h3>Cast</h3>
          <CastList credits={cast.slice(0, FEATURED_CAST)} />
          {cast.length > FEATURED_CAST && <details>
            <summary>More cast</summary>
            <CastList credits={cast.slice(FEATURED_CAST)} />
          </details>}
        </div>
      )}
      {loading && <p className="small muted" role="status">Loading title details…</p>}
      {error !== null && <WarningNote>{error}</WarningNote>}
      {data?.ratingsWarning && <WarningNote>{data.ratingsWarning}</WarningNote>}
    </section>
  );
}

export function WantedReason({ item }: { item: WantedItem }) {
  const runId = item.mediaType === "music" ? item.runId : null;
  const { data, error, loading } = useApi<{ decisions: Decision[] }>(runId === null ? null :
    `/api/decisions?${new URLSearchParams({
      mediaType: "music", subjectKind: item.subjectKind, subjectId: item.subjectId,
      runId, action: "search", outcome: "published", limit: "1",
    })}`);
  const legacy = runId !== null && item.reason === `promoted by discovery run ${runId}`;
  const decision = data?.decisions[0];
  const note = legacy || item.reason === decision?.reason ? null : item.reason;
  if (runId === null) {
    const text = wantedReasonText(item);
    return text === null ? null : <p className="small muted">{text}</p>;
  }
  const labels = { chart: "charts", recency: "recency", relevance: "relevance", popularity: "popularity", radio: "airplay" };
  const signals = Object.entries(labels).filter(([key]) => (decision?.components?.[key] ?? 0) > 0)
    .map(([, label]) => label);
  return <>
    <div>
      <h3>Why it was added</h3>
      <p className="small muted">
        {decision?.reason ?? (loading ? "Reading the original discovery decision…"
          : signals.length > 0 ? `The original run recorded ${new Intl.ListFormat("en").format(signals)} signals. It did not record a specific taste match.`
          : error !== null ? "The original discovery decision could not be loaded."
          : "Added by a discovery run. No more evidence was recorded for this release.")}
      </p>
    </div>
    {note !== null && note !== "Added by a discovery run." && <p className="small muted">{note}</p>}
    {error !== null && <WarningNote>{error}</WarningNote>}
  </>;
}
