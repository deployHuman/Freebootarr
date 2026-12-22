"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { MEDIA_LABELS } from "../../lib/media-quality";
import { useSharedApi } from "../../lib/useApi";
import type { MediaResponse } from "../../lib/types";
import { LibraryCollection } from "../LibraryCatalog";
import { LibraryScanPanel } from "../LibraryScanPanel";
import { MEDIA_TAB_ORDER, MediaSwitcher, MediaSwitcherBar, type MediaScope } from "../media-switcher/MediaSwitcher";
import { Shell } from "../Shell";
import { Button, Empty, ViewSwitcher } from "../ui";
import { LibraryFiles } from "./LibraryFiles";
import { LibraryMetadata } from "./LibraryMetadata";
import { LibraryReview } from "./LibraryReview";
import { LibraryTitleView } from "./LibraryTitleView";
import { MissingTracked } from "./MissingTracked";
import { MusicEnrichmentAttention } from "./MusicEnrichmentAttention";
import styles from "./library.module.css";

const PANELS = ["collection", "matches", "music-enrichment", "unmatched", "scan", "tools", "files", "metadata", "missing"] as const;
type Panel = typeof PANELS[number];
const TOOLS = [
  { panel: "files", label: "Files", description: "See file paths, quality and import decisions." },
  { panel: "metadata", label: "Metadata & artwork", description: "Refresh metadata, enrich music, write NFO/artwork, and manage the local artwork cache." },
  { panel: "missing", label: "Find missing tracked items", description: "Preview which items to add to Discover → Wanted." },
] as const;
type WorkspaceLocation = { panel: Panel; match: string | null; media: MediaScope; detail: string | null };
const INITIAL: WorkspaceLocation = { panel: "collection", match: null, media: "all", detail: null };
const COLLECTION_MEDIA = ["all", ...MEDIA_TAB_ORDER] as const;

function readLocation(): WorkspaceLocation {
  const params = new URLSearchParams(window.location.search);
  const detail = params.get("detail") || null;
  const panel = detail !== null
    ? "collection"
    : PANELS.find((value) => value === params.get("panel")) ?? "collection";
  const requestedMedia = params.get("media");
  const media = COLLECTION_MEDIA.find((value) => value === requestedMedia) ?? "all";
  return {
    panel,
    match: panel === "matches" ? params.get("match") || null : null,
    media,
    detail,
  };
}

export function LibraryWorkspace() {
  const [location, setLocation] = useState(INITIAL);
  const [scanMounted, setScanMounted] = useState(false);
  const [collectionMounted, setCollectionMounted] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [revision, setRevision] = useState(0);
  const onChanged = useCallback(() => setRevision((value) => value + 1), []);
  const mediaInfo = useSharedApi<MediaResponse>("/api/media", { ttlMs: 60_000 });

  const { panel, match, media, detail } = location;
  const enabledTypes =
    mediaInfo.data !== null && Array.isArray(mediaInfo.data.enabled) ? mediaInfo.data.enabled : null;
  const mediaScopes = COLLECTION_MEDIA.filter(
    (scope) => scope === "all" || enabledTypes === null || enabledTypes.includes(scope),
  );
  const requestedMediaDisabled =
    enabledTypes !== null && media !== "all" && !enabledTypes.includes(media);
  const requestedMediaLabel = media === "all" ? "All media" : MEDIA_LABELS[media];
  const attention = panel === "matches" || panel === "music-enrichment" || panel === "unmatched";
  const scanning = panel === "scan" || panel === "unmatched";
  const tools = panel === "tools" || TOOLS.some((tool) => tool.panel === panel);

  const show = useCallback((next: WorkspaceLocation) => {
    if (next.panel === "scan" || next.panel === "unmatched") setScanMounted(true);
    if (next.panel === "collection") setCollectionMounted(true);
    setLocation(next);
  }, []);

  useEffect(() => {
    const sync = () => show(readLocation());
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, [show]);

  function go(next: Panel, key: string | null = null) {
    if (panel === next && match === key && detail === null) return;
    const params = new URLSearchParams();
    if (next !== "collection") params.set("panel", next);
    if (key !== null) params.set("match", key);
    if (media !== "all") params.set("media", media);
    window.history.pushState(null, "", `${window.location.pathname}${params.size > 0 ? `?${params}` : ""}`);
    show({ panel: next, match: key, media, detail: null });
  }

  function chooseMedia(scope: MediaScope) {
    if (media === scope) return;
    const params = new URLSearchParams();
    if (panel !== "collection") params.set("panel", panel);
    if (match !== null) params.set("match", match);
    if (scope !== "all") params.set("media", scope);
    window.history.pushState(null, "", `${window.location.pathname}${params.size > 0 ? `?${params}` : ""}`);
    setLocation({ panel, match, media: scope, detail: null });
    setSelected(new Set());
  }

  function openTitle(catalogKey: string) {
    const params = new URLSearchParams({ detail: catalogKey });
    if (media !== "all") params.set("media", media);
    window.history.pushState(null, "", `${window.location.pathname}?${params}`);
    show({ panel: "collection", match: null, media, detail: catalogKey });
  }

  function closeTitle() {
    const params = new URLSearchParams();
    if (media !== "all") params.set("media", media);
    window.history.pushState(null, "", `${window.location.pathname}${params.size > 0 ? `?${params}` : ""}`);
    show({ panel: "collection", match: null, media, detail: null });
  }

  return (
    <Shell title="Library" actions={
      <>
        <Button small onClick={() => go("metadata")}>Metadata &amp; artwork</Button>
        <Button small variant={panel === "scan" ? undefined : "primary"} onClick={() => go("scan")}>Scan folders</Button>
        <Button small onClick={() => go(tools ? "collection" : "tools")}>Library tools</Button>
      </>
    }>
      <div className={styles.workspace}>
        {detail !== null ? (
          <LibraryTitleView key={detail} catalogKey={detail} onBack={closeTitle}
            onReview={(key) => go("matches", key)} onChanged={onChanged} />
        ) : (
          <>
        <MediaSwitcherBar>
          <ViewSwitcher label="Library views">
            <button type="button" className={`tab${panel === "collection" ? " active" : ""}`}
              aria-pressed={panel === "collection"} onClick={() => go("collection")}>Collection</button>
            <button type="button" className={`tab${attention ? " active" : ""}`}
              aria-pressed={attention} onClick={() => { if (!attention) go("matches"); }}>Needs attention</button>
          </ViewSwitcher>
          {panel === "collection" && <MediaSwitcher label="Library media"
            scopes={mediaScopes} active={requestedMediaDisabled ? null : media} onChange={chooseMedia} />}
        </MediaSwitcherBar>

        {panel === "collection" && requestedMediaDisabled ? (
          <Empty title={`${requestedMediaLabel} is not enabled`}>
            Enable this media type in <Link href="/setup">Setup</Link> or Settings → Music / Movies / TV → Library & quality before
            browsing its library.
          </Empty>
        ) : collectionMounted && <div hidden={panel !== "collection"}>
          <LibraryCollection media={media} onResetMedia={() => chooseMedia("all")} selected={selected} setSelected={setSelected}
            revision={revision} onScan={() => go("scan")} onReview={(key) => go("matches", key)}
            onOpenTitle={openTitle} />
        </div>}

        {attention && (
          <ViewSwitcher label="Review types">
            <button type="button" className={`tab${panel === "matches" ? " active" : ""}`}
              aria-pressed={panel === "matches"} onClick={() => go("matches")}>Metadata matches</button>
            <button type="button" className={`tab${panel === "music-enrichment" ? " active" : ""}`}
              aria-pressed={panel === "music-enrichment"} onClick={() => go("music-enrichment")}>Music enrichment</button>
            <button type="button" className={`tab${panel === "unmatched" ? " active" : ""}`}
              aria-pressed={panel === "unmatched"} onClick={() => go("unmatched")}>Unidentified files</button>
          </ViewSwitcher>
        )}
        {panel === "matches" && (
          <LibraryReview focus={match} onChanged={onChanged} onClear={() => go("matches")} onMetadata={() => go("metadata")} />
        )}
        {panel === "music-enrichment" && <MusicEnrichmentAttention />}
        {scanMounted && <div hidden={!scanning}>
          <LibraryScanPanel onAdopted={onChanged} attention={panel === "unmatched"} onReview={() => go("unmatched")} />
        </div>}

        {tools && (
          <>
            {panel === "tools" ? <ul className={styles.toolList}>
              {TOOLS.map((tool) => <li key={tool.panel}>
                <button type="button" className={styles.toolLink} aria-label={tool.label} onClick={() => go(tool.panel)}>
                  <strong>{tool.label}</strong><span className="small muted">{tool.description}</span>
                </button>
              </li>)}
            </ul> : (
              <ViewSwitcher label="Library tools">
                {TOOLS.map((tool) => (
                  <button type="button" className={`tab${panel === tool.panel ? " active" : ""}`}
                    key={tool.panel} aria-pressed={panel === tool.panel} onClick={() => go(tool.panel)}>{tool.label}</button>
                ))}
              </ViewSwitcher>
            )}
            {panel === "files" && <LibraryFiles />}
            {panel === "metadata" && <LibraryMetadata onChanged={onChanged} onReview={() => go("matches")} />}
            {panel === "missing" && <MissingTracked onChanged={onChanged} />}
          </>
        )}
          </>
        )}
      </div>
    </Shell>
  );
}
