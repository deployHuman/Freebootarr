"use client";

import { useEffect, useState } from "react";
import type { TasteArtistView } from "../../lib/types";
import { useApi } from "../../lib/useApi";
import { TitleDrawer, type MediaTile } from "../media-collection/MediaCollection";
import { Badge, Loading, WarningNote } from "../ui";
import styles from "./taste.module.css";

export type ArtistTile = MediaTile & { mbid: string };

export function useArtistInspector(mbid: string | null) {
  const details = useApi<{ artist: TasteArtistView }>(
    mbid === null ? null : `/api/taste/artists?${new URLSearchParams({ mbid })}`,
  );
  const artist = details.data?.artist;
  const [images, setImages] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (mbid === null || !artist?.imageUrl) return;
    const url = artist.imageUrl;
    setImages((current) => current.get(mbid) === url ? current : new Map(current).set(mbid, url));
  }, [artist, mbid]);
  return { ...details, artist, images };
}

export function ArtistFacts({ artist, error, loading }: Pick<
  ReturnType<typeof useArtistInspector>, "artist" | "error" | "loading"
>) {
  const type = artist?.type;
  const person = type === "Person";
  const group = type === "Group" || type === "Orchestra" || type === "Choir";
  const genres = artist?.genres ?? [];
  const tags = (artist?.tags ?? []).filter((tag) => !genres.includes(tag));
  const facts = [
    { label: "Type", value: type },
    { label: "Origin", value: artist?.area ?? artist?.country },
    { label: person ? "Birthplace" : group ? "Formed in" : "Started in", value: artist?.beginArea },
    { label: person ? "Born" : group ? "Formed" : "Started", value: artist?.lifeSpan?.begin },
    { label: person ? "Died" : "Ended", value: artist?.lifeSpan?.end },
  ].filter(({ value }) => Boolean(value));

  return <section className="stack" aria-label="Artist details">
    {loading && <Loading label="Loading artist details" />}
    {error !== null && <WarningNote>{error}</WarningNote>}
    {artist && <>
      {artist.disambiguation && <p>{artist.disambiguation}</p>}
      {facts.length > 0 && <dl className={styles.facts}>
        {facts.map(({ label, value }) => <div key={label}>
          <dt className="small muted">{label}</dt><dd>{value}</dd>
        </div>)}
      </dl>}
      {genres.length > 0 && <div>
        <h3>Genres</h3>
        <div className="chip-row">{genres.map((genre) => <Badge key={genre} tone="neutral">{genre}</Badge>)}</div>
      </div>}
      {tags.length > 0 && <div>
        <h3>Community tags</h3>
        <p className="small muted">{tags.join(" · ")}</p>
      </div>}
      {facts.length === 0 && genres.length === 0 && tags.length === 0 &&
        <p className="small muted">MusicBrainz has no dates, locations or genres for this artist yet.</p>}
      {artist.profileUrl && <a href={artist.profileUrl} target="_blank" rel="noreferrer">View on MusicBrainz</a>}
      {artist.imageUrl && <a className="small muted" href={artist.imageUrl} target="_blank" rel="noreferrer">
        Portrait via Wikimedia Commons
      </a>}
    </>}
  </section>;
}

export function ArtistDetails({
  tile, inspector, onClose,
}: {
  tile: ArtistTile;
  inspector: ReturnType<typeof useArtistInspector>;
  onClose: () => void;
}) {
  return <TitleDrawer tile={{
    ...tile,
    title: inspector.artist?.name ?? tile.title,
    image: inspector.artist?.imageUrl ?? tile.image,
  }} onClose={onClose}>
    <ArtistFacts {...inspector} />
  </TitleDrawer>;
}
