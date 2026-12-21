"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { apiJson, errorText } from "../../lib/api";
import { refreshDiscovery } from "../../lib/media-quality";
import type {
  Decision,
  MusicRecommendation,
  MusicRecommendationFeed,
  WantedAcquireReportView,
} from "../../lib/types";
import { useApi } from "../../lib/useApi";
import {
  Collection,
  TitleDrawer,
  coverImage,
  type MediaTile,
  type TileOverlay,
} from "../media-collection/MediaCollection";
import { Button, Card, Empty, ErrorNote, Loading, WarningNote, formatRelative } from "../ui";
import { WantedItemSearch } from "../discover/wanted-item-search";
import type { WantedItem, WantedRunReport } from "../discover/wanted-types";
import { ScoreGains } from "./ScoreGains";
import { StuckDecisions } from "./StuckDecisions";

type PickTile = MediaTile & { explanation: string | null; pick: MusicRecommendation };

type DownloadState =
  | { readonly phase: "adding" }
  | { readonly phase: "grabbing"; readonly item: WantedItem }
  | {
      readonly phase: "grabbed";
      readonly item: WantedItem;
      readonly message: string;
      readonly grabId: string | null;
    }
  | { readonly phase: "manual"; readonly item: WantedItem; readonly message: string }
  | { readonly phase: "error"; readonly error: string };

/**
 * The score breakdown of one recommended pick, read from the decision that
 * published it. The stuck list fetches a whole run at once; a pick fetches
 * its own single decision when its drawer opens.
 */
function PickGains({
  runId,
  subjectId,
  scoreWeights,
}: {
  runId: string | null;
  subjectId: string;
  scoreWeights: Readonly<Record<string, number>>;
}) {
  const path = runId === null
    ? null
    : `/api/decisions?${new URLSearchParams({
        runId,
        mediaType: "music",
        action: "search",
        outcome: "published",
        subjectId,
        limit: "1",
      })}`;
  const { data, loading, error } = useApi<{ decisions: Decision[] }>(path);
  if (path === null) return null;
  if (loading && data === null) {
    return <p className="small muted">Reading the score gains…</p>;
  }
  if (error !== null) return <WarningNote>{error}</WarningNote>;
  const decision = data?.decisions[0];
  if (decision === undefined) return null;
  return <ScoreGains decision={decision} scoreWeights={scoreWeights} />;
}

export function TasteImpact({
  staged,
  canRunSearch,
  savePreferences,
  scoreWeights,
  scoreFloor,
}: {
  staged: number;
  canRunSearch: boolean;
  savePreferences: () => Promise<boolean>;
  scoreWeights: Readonly<Record<string, number>>;
  scoreFloor: number | null;
}) {
  const { data, loading, error } = useApi<MusicRecommendationFeed>("/api/discover/music");
  const [detail, setDetail] = useState<PickTile | null>(null);
  const [showSkipped, setShowSkipped] = useState(false);
  const [running, setRunning] = useState(false);
  const [runNotice, setRunNotice] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [runErrors, setRunErrors] = useState<readonly { source: string; message: string }[]>([]);
  const [downloads, setDownloads] = useState<Readonly<Record<string, DownloadState>>>({});
  const activeDownloads = useRef(new Set<string>());

  const tiles: PickTile[] = (data?.cards ?? []).map((pick) => ({
    id: pick.catalogKey,
    title: pick.title,
    media: "music",
    image: coverImage(pick.coverId),
    description: pick.explanation ?? undefined,
    explanation: pick.explanation ?? null,
    pick,
  }));
  const discover = <Link className="button ghost small" href="/discover?media=music">Open music discovery</Link>;

  async function runSearch(): Promise<void> {
    if (running || !canRunSearch) return;
    setRunning(true);
    setRunNotice(null);
    setRunError(null);
    setRunErrors([]);
    try {
      if (staged > 0) {
        const saved = await savePreferences();
        if (!saved) {
          setRunError("Preferences were not saved; the search did not run.");
          return;
        }
      }
      const { report } = await apiJson<{ report: WantedRunReport }>("/api/wanted/run", "POST", {
        domainId: "music.release",
        promote: false,
      });
      setRunErrors(report.errors);
      setRunNotice(
        report.note ??
          `Checked ${report.considered} release${report.considered === 1 ? "" : "s"} — ` +
          `${report.published} recommendation${report.published === 1 ? "" : "s"} for your current gains.`,
      );
      refreshDiscovery();
    } catch (failure) {
      setRunError(errorText(failure));
    } finally {
      setRunning(false);
    }
  }

  async function download(tile: PickTile): Promise<void> {
    if (activeDownloads.current.has(tile.id)) return;
    const existing = downloads[tile.id];
    if (existing !== undefined && existing.phase !== "error") return;
    activeDownloads.current.add(tile.id);
    setDownloads((current) => ({ ...current, [tile.id]: { phase: "adding" } }));
    try {
      const added = await apiJson<{ item: WantedItem; created?: boolean }>("/api/wanted", "POST", {
        domainId: "music.release",
        subjectId: tile.pick.subjectId,
        subjectName: tile.pick.title,
        reason: ["Added from music recommendations.", tile.explanation].filter(Boolean).join(" "),
      });
      const item = added.item;
      if (item.state === "ignored" || item.state === "imported") {
        throw new Error(`Already ${item.state}; manage this entry in Wanted.`);
      }
      refreshDiscovery();
      setDownloads((current) => ({ ...current, [tile.id]: { phase: "grabbing", item } }));
      try {
        const { report } = await apiJson<{ report: WantedAcquireReportView }>(
          `/api/wanted/${encodeURIComponent(item.id)}/acquire`,
          "POST",
          { dryRun: false, confirm: true },
        );
        const outcome = report.items[0] ?? null;
        if (outcome?.outcome === "grabbed") {
          setDownloads((current) => ({
            ...current,
            [tile.id]: {
              phase: "grabbed",
              item,
              grabId: outcome.grabId,
              message: `Downloading ${outcome.release ?? item.subjectName}.`,
            },
          }));
        } else {
          const reason = outcome?.reason ?? report.reason ?? "no approved release was found";
          setDownloads((current) => ({
            ...current,
            [tile.id]: {
              phase: "manual",
              item,
              message: `Added to Wanted, but nothing was grabbed automatically: ${reason}. Pick a release below.`,
            },
          }));
        }
        refreshDiscovery();
      } catch (failure) {
        setDownloads((current) => ({
          ...current,
          [tile.id]: {
            phase: "manual",
            item,
            message: `Added to Wanted, but the automatic grab failed: ${errorText(failure)}. Pick a release below.`,
          },
        }));
        refreshDiscovery();
      }
    } catch (failure) {
      setDownloads((current) => ({
        ...current,
        [tile.id]: { phase: "error", error: errorText(failure) },
      }));
    } finally {
      activeDownloads.current.delete(tile.id);
    }
  }

  function downloadFromCard(tile: PickTile): void {
    setDetail(tile);
    void download(tile);
  }

  const overlayFor = (tile: PickTile): TileOverlay => {
    const state = downloads[tile.id];
    const busy = state?.phase === "adding" || state?.phase === "grabbing";
    return {
      primary: {
        id: "download",
        icon: state?.phase === "grabbed" ? "check" : "plus",
        text: busy ? "Downloading…" : "Download",
        label: `Download ${tile.title}`,
        title: "Add this album to Wanted and grab the best approved release from your sites",
        disabled: busy,
        onClick: () => downloadFromCard(tile),
      },
    };
  };

  const detailState = detail === null ? undefined : downloads[detail.id];

  return <Card
    title="Discovery preview"
    subtitle={data?.generatedAt ? `Recommendations generated ${formatRelative(data.generatedAt)}.` :
      "Run a search to see what your taste discovers."}
    actions={<>
      <Button
        small
        variant="primary"
        onClick={() => void runSearch()}
        disabled={running || !canRunSearch}
        title={staged > 0
          ? "Saves your pending taste changes, then runs music discovery with them. Nothing is added to Wanted."
          : "Runs music discovery with your saved taste. Nothing is added to Wanted."}
      >
        {running ? "Finding releases…" : "Run search now"}
      </Button>
      {discover}
    </>}
  >
    <div className="stack">
      {loading && <Loading label="Reading recommendations" />}
      {error !== null && <WarningNote>{error}</WarningNote>}
      {runError !== null && <ErrorNote>{runError}</ErrorNote>}
      {runNotice !== null && <p className="small" role="status">{runNotice}</p>}
      {runErrors.map(({ source: name, message }) => (
        <WarningNote key={`${name}:${message}`}>{name}: {message}</WarningNote>
      ))}
      {data?.tasteChanged === true && <WarningNote>
        These picks were generated before your latest changes. Run search now to refresh them.
      </WarningNote>}
      {data?.generatedAt && data.tasteChanged == null &&
        <p className="small muted">This run predates taste tracking. Its settings cannot be verified.</p>}
      {data && tiles.length === 0 && <Empty title={data.runId ? "No recommendations left to browse" : "No recommendations yet"}>
        Run search now to preview what your gains discover. Nothing is added to Wanted.
      </Empty>}
      {tiles.length > 0 && (
        <Collection
          label="Music recommendations"
          tiles={tiles}
          layout="grid"
          onOpen={setDetail}
          overlay={overlayFor}
        />
      )}
      {data?.runId && <details onToggle={(event) => setShowSkipped(event.currentTarget.open)}>
        <summary>Stuck in this search</summary>
        {showSkipped && (
          <StuckDecisions
            key={data.runId}
            runId={data.runId}
            scoreWeights={scoreWeights}
            scoreFloor={scoreFloor}
          />
        )}
      </details>}
    </div>
    {detail && <TitleDrawer
      tile={{ ...detail, description: undefined, badge: { label: "Discovery pick", tone: "neutral" } }}
      onClose={() => setDetail(null)}
    >
      <h3>Why this was recommended</h3>
      <p>{detail.explanation ?? "This run did not record an explanation for this release."}</p>
      <PickGains
        runId={data?.runId ?? null}
        subjectId={detail.pick.subjectId}
        scoreWeights={scoreWeights}
      />
      <div className="stack">
        {detailState?.phase === "adding" && (
          <p className="small muted" role="status">Adding to Wanted and searching your sites…</p>
        )}
        {detailState?.phase === "grabbing" && (
          <p className="small muted" role="status">
            Added to Wanted. Searching your sites for the best release…
          </p>
        )}
        {detailState?.phase === "grabbed" && (
          <>
            <p className="small" role="status">{detailState.message}</p>
            {detailState.grabId !== null && (
              <Link href={`/downloads?q=${encodeURIComponent(detailState.grabId)}`}>View in Downloads</Link>
            )}
          </>
        )}
        {detailState?.phase === "manual" && (
          <>
            <p className="small" role="status">{detailState.message}</p>
            <WantedItemSearch item={detailState.item} autoStart onChanged={refreshDiscovery} />
          </>
        )}
        {detailState?.phase === "error" && <ErrorNote>{detailState.error}</ErrorNote>}
        {(detailState === undefined || detailState.phase === "error") && (
          <div className="stack" style={{ gap: 6 }}>
            <div>
              <Button small variant="primary" onClick={() => void download(detail)}>
                Download
              </Button>
            </div>
            <p className="small muted">
              Adds this album to Wanted and grabs the best approved release from your sites.
            </p>
          </div>
        )}
        <div className="row">{discover}</div>
      </div>
    </TitleDrawer>}
  </Card>;
}
