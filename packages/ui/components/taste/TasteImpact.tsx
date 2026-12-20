"use client";

import Link from "next/link";
import { useState } from "react";
import type { Decision, MusicRecommendationFeed } from "../../lib/types";
import { useApi } from "../../lib/useApi";
import { Collection, TitleDrawer, coverImage, type MediaTile } from "../media-collection/MediaCollection";
import { Card, Empty, Loading, WarningNote, formatRelative } from "../ui";
import styles from "./taste.module.css";

type PickTile = MediaTile & { explanation: string | null };

function SkippedReleases({ runId }: { runId: string }) {
  const query = new URLSearchParams({ runId, mediaType: "music", action: "search", outcome: "rejected", limit: "4" });
  const { data, error, loading } = useApi<{ decisions: Decision[] }>(`/api/decisions?${query}`);
  if (loading) return <Loading label="Reading rejected releases" />;
  if (error !== null) return <WarningNote>{error}</WarningNote>;
  if (!data?.decisions.length) return <p className="small muted">No rejected releases were recorded.</p>;
  return <ul className={styles.evidence}>
    {data.decisions.map((decision) => <li key={decision.id}>
      <strong>{decision.subjectName ?? decision.subjectId}</strong>
      <span className="small muted">{decision.reasons?.map((reason) => reason.message).join(" · ") ||
        decision.reason || "No explanation recorded."}</span>
    </li>)}
  </ul>;
}

export function TasteImpact() {
  const { data, loading, error } = useApi<MusicRecommendationFeed>("/api/discover/music");
  const [detail, setDetail] = useState<PickTile | null>(null);
  const [showSkipped, setShowSkipped] = useState(false);
  const tiles = (data?.cards ?? []).slice(0, 4).map<PickTile>((pick) => ({
    id: pick.catalogKey,
    title: pick.title,
    media: "music",
    image: coverImage(pick.coverId),
    description: pick.explanation ?? undefined,
    explanation: pick.explanation ?? null,
  }));
  const discover = <Link className="button ghost small" href="/discover?media=music">Open music discovery</Link>;

  return <Card
    title="From your last run"
    subtitle={data?.generatedAt ? `Recommendations generated ${formatRelative(data.generatedAt)}.` :
      "See how your saved preferences shape real recommendations."}
    actions={discover}
  >
    <div className="stack">
      {loading && <Loading label="Reading recommendations" />}
      {error !== null && <WarningNote>{error}</WarningNote>}
      {data?.tasteChanged === true && <WarningNote>
        Generated before your latest changes. Find releases in Discover to see fresh results.
      </WarningNote>}
      {data?.generatedAt && data.tasteChanged == null &&
        <p className="small muted">This run predates taste tracking. Its settings cannot be verified.</p>}
      {data && tiles.length === 0 && <Empty title={data.runId ? "No recommendations left to browse" : "No discovery run yet"}>
        Open Music in Discover and choose Find releases. Saving preferences does not start a search or add anything to Wanted.
      </Empty>}
      {tiles.length > 0 && <Collection label="Recent music recommendations" tiles={tiles} layout="grid" onOpen={setDetail} />}
      {data?.runId && <details onToggle={(event) => setShowSkipped(event.currentTarget.open)}>
        <summary>Why releases were skipped</summary>
        {showSkipped && <SkippedReleases runId={data.runId} />}
      </details>}
    </div>
    {detail && <TitleDrawer tile={{ ...detail, description: undefined, badge: { label: "Last run", tone: "neutral" } }}
      onClose={() => setDetail(null)}>
      <h3>Why this was recommended</h3>
      <p>{detail.explanation ?? "This run did not record an explanation for this release."}</p>
      {discover}
    </TitleDrawer>}
  </Card>;
}
