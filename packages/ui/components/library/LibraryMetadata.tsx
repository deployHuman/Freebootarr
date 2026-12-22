"use client";

/**
 * The metadata tool.
 *
 * It reports what the cache holds and then refreshes it. Every refresh is a
 * proper run: it saves the catalog metadata, records the run, and—when
 * `library.write_metadata` is on—follows through with NFO and artwork writes.
 * A refresh merges: an empty provider answer marks a row stale and leaves the
 * cached value alone, so this page never needs a destructive verb.
 */

import Link from "next/link";
import { useApi } from "../../lib/useApi";
import { SCHEDULED_TASKS_HREF } from "../../lib/jobs";
import { ArtworkCachePanel } from "./ArtworkCachePanel";
import { MusicEnrichmentPanel } from "./MusicEnrichmentPanel";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  Loading,
  Stat,
  Table,
} from "../ui";
import type { LibraryMetadataSummaryResponse } from "../../lib/types";
import { METADATA_PATH, SETTINGS_METADATA_HREF, STATES } from "./metadata/metadataModel";
import { useMetadataRefresh } from "./metadata/useMetadataRefresh";
import { useMetadataWrites } from "./metadata/useMetadataWrites";
import { ActiveRefreshPanel, RefreshProgressPanel } from "./metadata/RefreshProgressViews";
import { ReportView, WriteReportView } from "./metadata/MetadataReportViews";

export function LibraryMetadata({ onChanged, onReview }: { onChanged: () => void; onReview: () => void }) {
  const summary = useApi<LibraryMetadataSummaryResponse>(METADATA_PATH);
  const {
    busy,
    error,
    lastRefresh,
    refreshProgress,
    elapsedMs,
    activeRefresh,
    backgroundRefresh,
    refresh,
  } = useMetadataRefresh(summary, onChanged);
  const {
    writePreview,
    writeApplied,
    writeBusy,
    writeError,
    undoPreview,
    undoApplied,
    writeMetadata,
    undoWrite,
  } = useMetadataWrites();

  const data = summary.data;
  const counts = data?.counts;
  const pending = data?.pendingCandidates ?? 0;

  return (
    <>

      {summary.error !== null && <ErrorNote>{summary.error}</ErrorNote>}
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      {writeError !== null && <ErrorNote>{writeError}</ErrorNote>}

      {data === null ? (
        summary.loading ? (
          <Loading label="reading the metadata summary" />
        ) : (
          <Empty title="The metadata summary could not be read">
            The server did not answer. Check that it is running and that the metadata routes are
            deployed, then reload this page.
          </Empty>
        )
      ) : (
        <details>
          <summary>Provider health and metadata coverage</summary>
          <Card title="Metadata states" subtitle="One row per subject, cached or waiting">
            <div className="chip-row">
              {STATES.map((state) => (
                <span className="chip" key={state}>
                  {state} · {counts?.[state] ?? 0}
                </span>
              ))}
            </div>
            <div className="small faint" style={{ marginTop: 10 }}>
              <strong style={{ color: "var(--muted)" }}>stale</strong> means a provider outage or
              an empty answer; the old value is kept. <strong style={{ color: "var(--muted)" }}>review</strong>{" "}
              means a conflict or a fuzzy match is waiting for a person.
            </div>
          </Card>

          <div className="grid grid-2">
            <Stat
              label="Missing artwork"
              value={data.missingArtwork}
              tone="amber"
              hint="no poster reference; the card shows initials"
            />
            <Stat label="Pending candidates" value={pending} tone="blue" hint="waiting for a decision" />
          </div>

          <Card
            title="Providers"
            subtitle="Whether the online fallback can answer right now"
            actions={pending > 0 ? <Button small onClick={onReview}>Review matches</Button> : undefined}
          >
            {data.providers.length === 0 ? (
              <Empty title="No metadata provider is configured">
                Local NFO and sidecar art still fill the catalog. Add TMDB in Settings to fill the
                gaps online.
              </Empty>
            ) : (
              <Table label="Metadata providers">
                <thead>
                  <tr>
                    <th>Provider</th>
                    <th>Available</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {data.providers.map((provider) => (
                    <tr key={provider.id}>
                      <td className="mono small">{provider.id}</td>
                      <td>
                        <Badge tone={provider.available ? "approved" : "rejected"}>
                          {provider.available ? "available" : "unavailable"}
                        </Badge>
                      </td>
                      <td className="small muted">{provider.reason ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
        </details>
      )}

      <Card
        title="Refresh metadata"
        subtitle="Saves catalog metadata, review matches, and NFO/artwork when library writes are on"
        actions={
          <Button small onClick={() => void refresh()} disabled={busy || activeRefresh !== null}>
            {busy ? "Refreshing…" : "Refresh metadata"}
          </Button>
        }
      >
        <p className="small faint" style={{ marginTop: 0 }}>
          Refresh checks every title, saves updated catalog metadata and queues review matches.
          When <Link href={SETTINGS_METADATA_HREF}>Settings → Media → Metadata &amp; artwork</Link> has
          library metadata writes on, the same run then writes NFO and artwork files; with the
          switch off the catalog is still updated and your library files are left untouched. For
          music, this sweep saves catalog metadata and copies cached cover art; embedded MP3/FLAC
          tags and album.nfo/album.json are written by <strong>Music enrichment</strong> below
          using MusicBrainz. This follows the browser request and stops if you leave the page. For
          an unattended sweep, use{" "}
          <Link href={SCHEDULED_TASKS_HREF}>Settings → Downloads &amp; import → Schedule</Link> and leave the{" "}
          <strong>Metadata refresh</strong> job on its schedule.
        </p>
        {backgroundRefresh !== null && (
          <>
            <p className="small muted" style={{ marginTop: 0 }}>
              A metadata refresh is already running. Wait for it to finish before starting another.
            </p>
            <ActiveRefreshPanel active={backgroundRefresh} elapsedMs={elapsedMs} />
          </>
        )}
        {refreshProgress !== null && (
          <RefreshProgressPanel progress={refreshProgress} elapsedMs={elapsedMs} />
        )}
        {lastRefresh === null && refreshProgress === null && backgroundRefresh === null && (
          <div className="small faint">
            No refresh has run in this tab yet. The latest completed run is also listed under{" "}
            <Link href={SCHEDULED_TASKS_HREF}>Settings → Downloads &amp; import → Schedule</Link>.
          </div>
        )}
        {lastRefresh !== null && (
          <>
            <div className="divider" />
            <div className="field-label" style={{ marginBottom: 6 }}>Latest result</div>
            <ReportView report={lastRefresh} />
          </>
        )}
      </Card>

      <Card
        title="Music enrichment"
        subtitle="MusicBrainz matching, embedded MP3/FLAC tags and album sidecars"
      >
        <MusicEnrichmentPanel onChanged={onChanged} />
      </Card>

      <Card
        title="Write NFO and artwork"
        subtitle="Preview first; writes stay off until the library metadata switch is enabled"
        actions={
          <>
            <Button small onClick={() => void writeMetadata(true)} disabled={writeBusy}>
              {writeBusy ? "Working…" : "Preview write"}
            </Button>
            {writePreview !== null && (
              <Button small variant="primary" onClick={() => void writeMetadata(false)} disabled={writeBusy}>
                Apply write
              </Button>
            )}
          </>
        }
      >
        <p className="small muted">Writes Kodi/TMM-style NFO files and Jellyfin-named poster, fanart, clearlogo and optional banner/landscape artwork beside your media. Run Refresh metadata first so titles have actor, genre and artwork facts; titles without rich details are refused instead of replacing an NFO with a skeleton. Preview reads cached artwork only and Apply fetches missing provider images. Existing files are backed up before replacement and local sidecar art is kept.</p>
        {writePreview === null && writeApplied === null && (
          <div className="small faint">No write has been previewed in this tab yet.</div>
        )}
        {writePreview !== null && (
          <>
            <div className="field-label" style={{ marginBottom: 6 }}>Preview</div>
            <WriteReportView report={writePreview} applied={false} />
          </>
        )}
        {writeApplied !== null && (
          <>
            <div className="divider" />
            <div className="field-label" style={{ marginBottom: 6 }}>Applied</div>
            <WriteReportView report={writeApplied} applied />
            {writeApplied.runId !== null && (
              <div className="toolbar" style={{ marginTop: 10 }}>
                <Button
                  small
                  onClick={() => void undoWrite(writeApplied.runId as string, true)}
                  disabled={writeBusy}
                >
                  Preview undo
                </Button>
                {undoPreview !== null && (
                  <Button
                    small
                    variant="primary"
                    onClick={() => void undoWrite(writeApplied.runId as string, false)}
                    disabled={writeBusy}
                  >
                    Apply undo
                  </Button>
                )}
              </div>
            )}
            {undoPreview !== null && (
              <div className="small muted" style={{ marginTop: 8 }}>
                Undo preview: {undoPreview.counts.undone} planned, {undoPreview.counts.refused} refused.
              </div>
            )}
            {undoApplied !== null && (
              <div className="small" style={{ marginTop: 8, color: "var(--green)" }}>
                Undone: {undoApplied.counts.undone} files, {undoApplied.counts.refused} refused.
              </div>
            )}
          </>
        )}
      </Card>

      <Card
        title="Local artwork cache"
        subtitle="Provider images kept outside your media folders for fast, offline posters"
      >
        <p className="small muted" style={{ marginTop: 0 }}>
          This cache stores provider images on disk separately from your media library. Pages load
          posters from here, and NFO/artwork writes copy them into media folders instead of
          downloading them again. Enable it and set its limits under{" "}
          <Link href={SETTINGS_METADATA_HREF}>Settings → Media → Metadata &amp; artwork</Link>.
        </p>
        <ArtworkCachePanel />
      </Card>
    </>
  );
}
