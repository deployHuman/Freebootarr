"use client";

/** Full-size view for a music recommendation in Discover. */

import { useApi } from "../../lib/useApi";
import type { MusicRecommendationFeed } from "../../lib/types";
import { Empty, Loading } from "../ui";
import { coverImage } from "../media-collection/MediaCollection";
import { TitleBackBar, TitleDetailLayout } from "./TitleDetailLayout";
import styles from "./title.module.css";

export function MusicTitleView({
  catalogKey, onBack,
}: {
  catalogKey: string;
  onBack: () => void;
}) {
  const feed = useApi<MusicRecommendationFeed>("/api/discover/music");
  const pick = feed.data?.cards.find((card) => card.catalogKey === catalogKey) ?? null;
  if (pick === null) {
    return (
      <TitleBackBar onBack={onBack} label="Back to Discover">
        {feed.loading ? <Loading label="Loading recommendation" /> : (
          <Empty title="This recommendation is no longer in the current feed">
            The music discovery run was refreshed. Go back to see the current picks.
          </Empty>
        )}
      </TitleBackBar>
    );
  }
  return (
    <TitleDetailLayout
      media="music"
      title={pick.title}
      posterUrl={coverImage(pick.coverId)}
      backdrops={[]}
      onBack={onBack}
      backLabel="Back to Discover"
    >
      <section className={styles.recSection} aria-label="Why this was recommended">
        <h2>Why this was recommended</h2>
        <p>{pick.explanation ?? "The discovery run recorded this release without a written reason."}</p>
        {pick.score !== null && (
          <p className="small muted">Discovery score: {pick.score.toFixed(2)}</p>
        )}
      </section>
    </TitleDetailLayout>
  );
}
