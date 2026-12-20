"use client";

/** The discover title drawer: details, season mode, quality and availability. */

import type { ReactNode } from "react";
import { ErrorNote, Button, Field, Badge } from "../ui";
import { TitleDrawer } from "../media-collection/MediaCollection";
import { AvailabilityPanel } from "./availability";
import { ScreenDetails } from "./TitleDetails";
import { STATUS_LABEL, STATUS_TONE } from "./wanted-model";
import type { BrowseTile } from "./BrowseFeed";

export function BrowseDetailDrawer({
  tile,
  error,
  notice,
  busy,
  defaultMode,
  modes,
  onModeChange,
  bestQuality,
  onBestQualityChange,
  isWanted,
  action,
  onDismiss,
  onClose,
  onAdded,
}: {
  tile: BrowseTile;
  error: string | null;
  notice: string | null;
  busy: boolean;
  defaultMode: "latest" | "all";
  modes: Record<string, "latest" | "all">;
  onModeChange: (id: string, mode: "latest" | "all") => void;
  bestQuality: Set<string>;
  onBestQualityChange: (id: string, checked: boolean) => void;
  isWanted: (tile: BrowseTile) => boolean;
  action: (tile: BrowseTile, fromDetail?: boolean) => ReactNode;
  onDismiss: (tile: Extract<BrowseTile, { kind: "screen" }>) => void;
  onClose: () => void;
  onAdded: (tile: BrowseTile) => void;
}) {
  const detailTile = tile;
  return (
    <TitleDrawer tile={detailTile} onClose={onClose}>
          {error !== null && <ErrorNote>{error}</ErrorNote>}
          {notice !== null && <p role="status">{notice}</p>}
          {detailTile.kind === "screen" ? <>
            <ScreenDetails catalogKey={detailTile.card.catalogKey} fallback={detailTile.card} />
            {detailTile.card.wantedStatus !== undefined && (
              <div className="small" role="status" aria-label="Wanted status">
                <Badge tone={STATUS_TONE[detailTile.card.wantedStatus.phase]}>
                  {STATUS_LABEL[detailTile.card.wantedStatus.phase]}
                </Badge>{" "}
                {detailTile.card.wantedStatus.summary}
              </div>
            )}
            {detailTile.media === "tv" && !isWanted(detailTile) && (
              <Field label="Seasons to want">
                <select className="select" aria-label={`Season mode for ${detailTile.title}`}
                  value={modes[detailTile.id] ?? defaultMode} disabled={busy}
                  onChange={(event) => {
                    const value = event.target.value === "all" ? "all" : "latest";
                    onModeChange(detailTile.id, value);
                  }}>
                  <option value="latest">Latest aired season + future</option>
                  <option value="all">Want everything — all aired seasons</option>
                </select>
              </Field>
            )}
          </> : <>
            {detailTile.pick.explanation && <div><h3>Why this was recommended</h3><p>{detailTile.pick.explanation}</p></div>}
            {detailTile.pick.score !== null && <p className="small muted">Discovery score: {detailTile.pick.score.toFixed(2)}</p>}
          </>}
          {detailTile.kind === "screen" && !isWanted(detailTile) && (
            <label className="small" style={{ display: "flex", alignItems: "center", gap: "0.35rem" }}>
              <input
                type="checkbox"
                checked={bestQuality.has(detailTile.id)}
                onChange={(event) => onBestQualityChange(detailTile.id, event.target.checked)}
              />
              Fetch best quality
            </label>
          )}
          <div className="toolbar">
            {action(detailTile, true)}
            {detailTile.kind === "screen" && !isWanted(detailTile) && (
              <Button small variant="ghost" onClick={() => onDismiss(detailTile)} disabled={busy}>Not interested</Button>
            )}
          </div>
          {detailTile.kind === "screen" && (
            <AvailabilityPanel
              card={detailTile.card}
              seasonMode={modes[detailTile.id] ?? defaultMode}
              bestQuality={bestQuality.has(detailTile.id)}
              onFetched={() => onAdded(detailTile)}
            />
          )}
    </TitleDrawer>
  );
}
