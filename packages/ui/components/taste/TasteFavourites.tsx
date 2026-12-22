"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { apiJson, errorText } from "../../lib/api";
import { useApi, useSharedApi } from "../../lib/useApi";
import { MEDIA_LABELS } from "../../lib/media-quality";
import type {
  FavouriteSyncResponse,
  FavouriteSyncResult,
  IntegrationInstanceView,
  IntegrationsResponse,
  IntegrationUsersResponse,
  MediaResponse,
  MediaType,
  TasteCandidate,
  TasteCandidateDecisionResponse,
  TasteCandidateRelation,
  TasteInboxResponse,
  UnresolvedFavourite,
} from "../../lib/types";
import { Shell } from "../Shell";
import { Collection, LayoutControl, TitleDrawer, type Layout, type MediaTile } from "../media-collection/MediaCollection";
import { MediaSwitcher, type MediaScope } from "../media-switcher/MediaSwitcher";
import { ScreenDetails } from "../discover/TitleDetails";
import { ArtistFacts, useArtistInspector } from "./ArtistDetails";
import styles from "./taste.module.css";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  Field,
  Loading,
  ViewSwitcher,
} from "../ui";

type InboxView = "pending" | "overlap" | "rejected" | "all";

const MEDIA_BADGES: Readonly<Record<MediaType, string>> = {
  music: "Artist",
  movie: "Movie",
  tv: "Series",
};

const PROVIDER_LABELS: Readonly<Record<string, string>> = {
  musicbrainz: "MusicBrainz",
  tmdb: "TMDb",
  tvdb: "TVDb",
  imdb: "IMDb",
};

const RELATION_LABELS: Readonly<Record<TasteCandidateRelation, string>> = {
  new: "pending",
  accepted: "accepted",
  "in-taste": "already in taste",
  blocked: "blocked",
  rejected: "rejected",
  ignored: "ignored",
};

const RELATION_TONES: Readonly<Record<TasteCandidateRelation, string>> = {
  new: "deferred",
  accepted: "ready",
  "in-taste": "ready",
  blocked: "rejected",
  rejected: "rejected",
  ignored: "neutral",
};

function mediaServer(instance: IntegrationInstanceView): boolean {
  return (
    (instance.kind === "jellyfin" || instance.kind === "emby") &&
    instance.available &&
    instance.enabled
  );
}

function subjectLabel(candidate: TasteCandidate): string {
  return candidate.name ?? candidate.subjectId;
}

function acceptLabel(candidate: TasteCandidate): string {
  if (candidate.mediaType === "music" && candidate.subjectKind === "artist") return "Save artist";
  if (candidate.subjectKind === "movie") return "Accept movie";
  if (candidate.subjectKind === "series") return "Accept series";
  return "Accept";
}

function relationNote(candidate: TasteCandidate): string | null {
  switch (candidate.relation) {
    case "in-taste":
      return "This artist is already saved to your profile.";
    case "blocked":
      return "This artist is in your blocked list; accepting it is refused until the block is removed.";
    case "accepted":
      return candidate.mediaType === "music" && candidate.subjectKind === "artist"
        ? "Saved to your profile."
        : "Accepted as a like.";
    case "rejected":
      return "Rejected; the taste is unchanged.";
    case "ignored":
      return candidate.reason ?? "Ignored.";
    case "new":
      return null;
  }
}

function evidenceSummary(candidate: TasteCandidate): string {
  if (candidate.evidence.length === 0) return "No favourite evidence recorded.";
  const counts = new Map<string, number>();
  for (const entry of candidate.evidence) {
    const type = entry.itemType === "series" ? "show" : entry.itemType;
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  const items = [...counts].map(([type, count]) => `${count} ${type}${count === 1 ? "" : "s"}`);
  return `Hearted: ${new Intl.ListFormat("en").format(items)}`;
}

function unresolvedReason(reason: UnresolvedFavourite["reason"]): string {
  switch (reason) {
    case "missing-mbid":
      return "no MusicBrainz id";
    case "missing-provider-id":
      return "no supported provider id";
    case "various-artists":
      return "Various Artists is not an artist";
  }
}

function inboxPath(view: InboxView, media: MediaScope, offset: number): string {
  const params = new URLSearchParams();
  if (view === "pending") params.set("status", "pending");
  else if (view === "overlap") params.set("overlap", "true");
  else if (view === "rejected") params.set("status", "rejected");
  if (media !== "all") params.set("mediaType", media);
  if (offset > 0) params.set("offset", String(offset));
  const query = params.toString();
  return query.length === 0 ? "/api/taste/inbox" : `/api/taste/inbox?${query}`;
}

function overlapCount(relations: Record<string, number>): number {
  return (
    (relations.accepted ?? 0) + (relations["in-taste"] ?? 0) + (relations.blocked ?? 0)
  );
}

function allCount(relations: Record<string, number>): number {
  return Object.values(relations).reduce((sum, count) => sum + count, 0);
}

export function TasteFavourites({
  tabs,
  qualityBar,
}: {
  tabs: ReactNode;
  qualityBar?: ReactNode;
}) {
  const integrations = useApi<IntegrationsResponse>("/api/integrations");
  const instances = (integrations.data?.instances ?? []).filter(mediaServer);

  const [chosenInstance, setChosenInstance] = useState("");
  const [chosenUser, setChosenUser] = useState("");
  const activeInstance =
    chosenInstance !== "" ? chosenInstance : (instances[0]?.id ?? "");

  const users = useApi<IntegrationUsersResponse>(
    activeInstance === ""
      ? null
      : `/api/integrations/${encodeURIComponent(activeInstance)}/users`,
  );
  const activeUser =
    chosenUser !== "" ? chosenUser : (users.data?.users[0]?.id ?? "");

  const [view, setView] = useState<InboxView>("pending");
  const [media, setMedia] = useState<MediaScope>("all");
  const [offset, setOffset] = useState(0);
  const [layout, setLayout] = useState<Layout>("grid");
  const [detail, setDetail] = useState<(MediaTile & { candidate: TasteCandidate }) | null>(null);
  const inspector = useArtistInspector(detail?.candidate.mbid ?? null);
  const mediaInfo = useSharedApi<MediaResponse>("/api/media", { ttlMs: 60_000 });
  const enabledTypes =
    mediaInfo.data !== null && Array.isArray(mediaInfo.data.enabled) ? mediaInfo.data.enabled : null;
  const requestedMediaDisabled =
    enabledTypes !== null && media !== "all" && !enabledTypes.includes(media);
  const inbox = useApi<TasteInboxResponse>(
    requestedMediaDisabled ? null : inboxPath(view, media, offset),
  );

  useEffect(() => {
    const apply = (): void => {
      const raw = new URLSearchParams(window.location.search).get("media");
      setMedia(raw === "music" || raw === "movie" || raw === "tv" || raw === "all" ? raw : "all");
    };
    apply();
    window.addEventListener("popstate", apply);
    return () => window.removeEventListener("popstate", apply);
  }, []);

  function chooseMedia(scope: MediaScope): void {
    setMedia(scope);
    setOffset(0);
    const url = new URL(window.location.href);
    if (scope === "all") url.searchParams.delete("media");
    else url.searchParams.set("media", scope);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }
  const [syncing, setSyncing] = useState(false);
  const [deciding, setDeciding] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastSync, setLastSync] = useState<FavouriteSyncResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function sync(): Promise<void> {
    if (activeInstance === "" || activeUser === "") return;
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const payload = await apiJson<FavouriteSyncResponse>(
        `/api/integrations/${encodeURIComponent(activeInstance)}/favourites/sync`,
        "POST",
        { userId: activeUser },
      );
      const result = payload.sync;
      setLastSync(result);
      setNotice(
        `Read ${result.considered} favourites: ${result.pending} pending, ` +
          `${result.accepted} already accepted, ${result.rejected} rejected, ` +
          `${result.ignored} ignored. ${result.unresolved.length} could not be resolved.`,
      );
      if (offset > 0) setOffset(0);
      else inbox.reload();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setSyncing(false);
    }
  }

  async function decide(
    candidate: TasteCandidate,
    action: "accept" | "reject",
  ): Promise<void> {
    setDeciding(candidate.id);
    setError(null);
    setNotice(null);
    try {
      const payload = await apiJson<TasteCandidateDecisionResponse>(
        `/api/taste/inbox/${candidate.id}/${action}`,
        "POST",
        {},
      );
      const label = subjectLabel(payload.candidate);
      setNotice(
        action === "accept"
          ? payload.candidate.mediaType === "music" && payload.candidate.subjectKind === "artist"
            ? `Saved ${label} to your profile.`
            : `Accepted ${label} as a like.`
          : `Rejected ${label}; the taste is unchanged.`,
      );
      const page = inbox.data?.page;
      if (view === "pending" && page?.returned === 1 && offset > 0) {
        setOffset(Math.max(0, offset - page.limit));
      } else inbox.reload();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setDeciding(null);
    }
  }

  const relations = inbox.data?.relations ?? {};
  const mediaCounts = inbox.data?.mediaCounts ?? {};
  const pending = relations.new ?? inbox.data?.counts.pending ?? 0;
  const views: readonly { id: InboxView; label: string; count: number }[] = [
    { id: "pending", label: "Needs review", count: pending },
    { id: "overlap", label: "Overlap", count: overlapCount(relations) },
    { id: "rejected", label: "Rejected", count: relations.rejected ?? 0 },
    { id: "all", label: "All", count: allCount(relations) },
  ];
  const presentMedia = (["music", "movie", "tv"] as const).filter(
    (type) =>
      (mediaCounts[type] ?? 0) > 0 ||
      (type === media && (enabledTypes === null || enabledTypes.includes(type))),
  );
  const requestedMediaLabel = media === "all" ? "All media" : MEDIA_LABELS[media];
  const candidates = inbox.data?.candidates ?? [];
  const page = inbox.data?.page;
  const tiles = candidates.map((candidate) => {
    return {
      id: String(candidate.id),
      title: subjectLabel(candidate),
      media: candidate.mediaType,
      image: candidate.mbid !== null
        ? inspector.images.get(candidate.mbid) ?? null
        : candidate.posterUrl ?? null,
      description: `${MEDIA_BADGES[candidate.mediaType]} · ${evidenceSummary(candidate)}`,
      badge: { label: RELATION_LABELS[candidate.relation], tone: RELATION_TONES[candidate.relation] },
      candidate,
    };
  });
  const emptyTitle: Readonly<Record<InboxView, string>> = {
    pending: "Nothing waiting",
    overlap: "No overlap yet",
    rejected: "No rejected favourites",
    all: "No favourites read yet",
  };
  const emptyBody: Readonly<Record<InboxView, string>> = {
    pending:
      "Reading favourites puts suggestions here without changing your profile.",
    overlap:
      "Favourites already accepted, saved or blocked appear here.",
    rejected: "Hearts you rejected appear here and survive the next sync.",
    all: "Read a Jellyfin or Emby user's favourites above to fill this review queue.",
  };

  return (
    <Shell
      title="Taste"
      subtitle="Review music, movies and series from your media-server favourites."
      actions={<Badge tone="neutral">{pending} to review</Badge>}
    >
      {tabs}
      <div id="taste-panel" role={tabs ? "tabpanel" : undefined}
        aria-labelledby={tabs ? "taste-tab-favourites" : undefined} className={styles.workspace}>
      <details className={styles.disclosure} open={instances.length === 0 || (candidates.length === 0 && pending === 0) ? true : undefined}>
        <summary>Import favourites from Jellyfin or Emby</summary>
      <Card
        title="Read favourites"
        subtitle="Choose whose hearts to import. This does not switch profiles or change your taste."
      >
        {integrations.loading && <Loading label="Reading integrations" />}
        {integrations.error !== null && <ErrorNote>{integrations.error}</ErrorNote>}
        {!integrations.loading && integrations.error === null && instances.length === 0 && (
          <Empty title="No Jellyfin or Emby instance">
            Add one in{" "}
            <Link href="/settings?scope=shared&category=providers&tab=servers">
              Settings → Connections → Servers
            </Link>{" "}
            first.
          </Empty>
        )}
        {instances.length > 0 && (
          <div className={styles.importControls}>
            <Field label="Media server">
              <select value={activeInstance} onChange={(event) => {
                setChosenInstance(event.target.value);
                setChosenUser("");
                setNotice(null);
                setLastSync(null);
              }}>
                {instances.map((instance) => <option key={instance.id} value={instance.id}>
                  {instance.name} ({instance.kind})
                </option>)}
              </select>
            </Field>
            <Field label="Import favourites from">
              <select value={activeUser} onChange={(event) => setChosenUser(event.target.value)}
                disabled={users.loading || users.error !== null}>
                {(users.data?.users ?? []).map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
              </select>
            </Field>
            <Button onClick={() => void sync()} disabled={syncing || activeInstance === "" || activeUser === ""}>
              {syncing ? "Reading…" : "Read favourites"}
            </Button>
          </div>
        )}
        {users.loading && <Loading label="Reading users" />}
        {users.error !== null && <ErrorNote>{users.error}</ErrorNote>}
        {!users.loading && users.error === null && users.data?.users.length === 0 &&
          <p className="muted">This instance listed no users.</p>}
      </Card>
      </details>
      {notice !== null && <p className="small" role="status">{notice}</p>}
      {lastSync !== null && lastSync.unresolved.length > 0 && <details className={styles.disclosure} open>
        <summary>Could not match {lastSync.unresolved.length} favourite{lastSync.unresolved.length === 1 ? "" : "s"}</summary>
        <ul className={styles.evidence}>
          {lastSync.unresolved.map((entry) => <li key={`${entry.itemId}-${entry.itemType}`}>
            {entry.itemName} ({entry.itemType}) — {unresolvedReason(entry.reason)}
          </li>)}
        </ul>
      </details>}
      {error !== null && <ErrorNote>{error}</ErrorNote>}

      <div className={styles.favouriteTools}>
      <ViewSwitcher label="Favourite views">
        {views.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className={`tab${view === entry.id ? " active" : ""}`}
            aria-pressed={view === entry.id}
            onClick={() => { setView(entry.id); setOffset(0); }}
          >
            {entry.label} <span className="nav-count">{entry.count}</span>
          </button>
        ))}
      </ViewSwitcher>

      {(presentMedia.length > 1 || media !== "all") && (
        <MediaSwitcher label="Favourite media" scopes={["all", ...presentMedia]}
          active={requestedMediaDisabled ? null : media}
          counts={{ ...mediaCounts, all: allCount(relations) }}
          onChange={chooseMedia} />
      )}

      <LayoutControl layout={layout} onChange={setLayout} />
      </div>
      <section aria-label="Favourite candidates" className="stack">
        {requestedMediaDisabled ? (
          <Empty title={`${requestedMediaLabel} is not enabled`}>
            Enable this media type in <Link href="/setup">Setup</Link> or Settings → Music / Movies / TV → Library & quality to review
            its favourites.
          </Empty>
        ) : (
          <>
            {inbox.loading && <Loading label="Reading favourites" />}
            {inbox.error !== null && <ErrorNote>{inbox.error}</ErrorNote>}
            {!inbox.loading && inbox.error === null && candidates.length === 0 && (
              <Empty title={emptyTitle[view]}>{emptyBody[view]}</Empty>
            )}
            {tiles.length > 0 && <Collection label="Favourites" layout={layout} tiles={tiles} onOpen={setDetail}
              action={({ candidate }) => candidate.status === "pending" && <div className={styles.reviewActions}>
                <Button small variant="primary" onClick={() => void decide(candidate, "accept")} disabled={deciding !== null}>
                  {acceptLabel(candidate)}
                </Button>
                <Button small variant="ghost" onClick={() => void decide(candidate, "reject")} disabled={deciding !== null}>
                  Dismiss
                </Button>
              </div>} />}
            {page && (page.total > page.limit || offset > 0) && <div className="row">
              <Button small disabled={offset === 0 || inbox.loading} onClick={() => setOffset(Math.max(0, offset - page.limit))}>Previous</Button>
              <span className="small muted">{page.returned === 0 ? 0 : offset + 1}–{offset + page.returned} of {page.total}</span>
              <Button small disabled={offset + page.returned >= page.total || inbox.loading}
                onClick={() => setOffset(offset + page.limit)}>Next</Button>
            </div>}
          </>
        )}
      </section>
      {qualityBar && <details className={styles.disclosure}><summary>Music quality gate</summary>{qualityBar}</details>}
      </div>
      {detail && <TitleDrawer tile={{ ...detail, image: inspector.artist?.imageUrl ?? detail.image }}
        onClose={() => setDetail(null)}>
        {relationNote(detail.candidate) && <p className="small muted">{relationNote(detail.candidate)}</p>}
        <section className="stack" aria-label="Why this was suggested">
          <h3>Why this was suggested</h3>
          <p className="small muted">Imported from {instances.find(({ id }) => id === detail.candidate.instanceId)?.name
            ?? detail.candidate.source}. Importing never changes your profile.</p>
          <ul className={styles.evidence}>
            {detail.candidate.evidence.map((entry) => <li key={`${entry.userId}:${entry.itemId}`}>
              <strong>{entry.itemName}</strong>
              <span className="small muted">{entry.itemType}{entry.albumName ? ` · ${entry.albumName}` : ""}</span>
            </li>)}
          </ul>
        </section>
        {detail.candidate.mbid !== null && <ArtistFacts {...inspector} />}
        {detail.candidate.catalogKey && <ScreenDetails catalogKey={detail.candidate.catalogKey} />}
        <details><summary>Technical details</summary>
          <p className="small muted">{PROVIDER_LABELS[detail.candidate.provider] ?? detail.candidate.provider} · {detail.candidate.subjectId}</p>
        </details>
      </TitleDrawer>}
    </Shell>
  );
}
