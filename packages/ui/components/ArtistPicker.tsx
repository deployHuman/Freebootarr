"use client";

import { useEffect, useRef, useState } from "react";
import { apiJson, errorText, validationDetailsOf } from "../lib/api";
import {
  ARTIST_SEARCH_DEBOUNCE_MS,
  ARTIST_SEARCH_MIN_CHARS,
  foldArtistName,
} from "../lib/taste";
import { useApi } from "../lib/useApi";
import { useDebouncedValue } from "../lib/useDebouncedValue";
import type {
  TasteArtistEntry,
  TasteArtistImagesResponse,
  TasteArtistView,
  TasteArtistWriteResponse,
  TasteArtistsResponse,
  ValidationError,
} from "../lib/types";
import { Badge, Button, Empty, ErrorNote, Loading } from "./ui";
import { MBID_PATTERN } from "./controls/mbid";
import { Collection } from "./media-collection/MediaCollection";
import type { ArtistTile } from "./taste/ArtistDetails";

function labelOf(role: "seed" | "blocked"): string {
  return role === "seed" ? "Save artist" : "Block";
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter((word) => word.length > 0);
  const first = words[0]?.[0] ?? "?";
  const last = words.length > 1 ? (words[words.length - 1]?.[0] ?? "") : "";
  return `${first}${last}`.toUpperCase();
}

/** A portrait when one was found, initials when it was not. */
function ArtistAvatar({
  id,
  name,
  url,
}: {
  id: string;
  name: string | null;
  url: string | null;
}) {
  const [failed, setFailed] = useState(false);
  if (url !== null && !failed) {
    return (
      <img
        className="artist-avatar"
        src={url}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <span className="artist-avatar artist-avatar-empty" aria-hidden="true" data-for={id}>
      {initials(name ?? "?")}
    </span>
  );
}

function ariaLabelOf(artist: TasteArtistView, role: "seed" | "blocked"): string {
  return `Search ${role} artists: ${artist.name ?? artist.mbid}`;
}

/** "1996–2017", "from 1996", "until 1970" — the facts a duplicate needs. */
function spanOf(artist: TasteArtistView): string | null {
  const span = artist.lifeSpan ?? null;
  if (span === null) return null;
  const begin = span.begin;
  const end = span.end;
  if (begin !== null && end !== null) return `${begin}–${end}`;
  if (begin !== null) return span.ended ? `${begin}–` : `from ${begin}`;
  if (end !== null) return `until ${end}`;
  return span.ended ? "ended" : null;
}

/**
 * Seed or blocked artists: a name lookup that saves the id and its display
 * facts.
 *
 * Typing is debounced and needs three characters, because every change used to
 * be a provider request. A hit shows what tells two same-named artists apart —
 * type, country or area, life span, disambiguation, the alias the query matched
 * and a best-effort portrait — and links to its MusicBrainz page for the rest.
 *
 * The saved list draws from the stored name, so opening the page costs no
 * lookup. An entry saved before names were stored resolves once; the route
 * writes the name it learns, and the page reloads that entry as named.
 */
export function ArtistPicker({
  role,
  title,
  subtitle,
  ids,
  onChanged,
  onOpen,
  portraits,
}: {
  role: "seed" | "blocked";
  title: string;
  subtitle: string;
  ids: readonly TasteArtistEntry[];
  /** Re-read `/api/taste` after a write, so the lists and header counts stay true. */
  onChanged: () => void;
  onOpen: (tile: ArtistTile) => void;
  portraits: ReadonlyMap<string, string>;
}) {
  const [query, setQuery] = useState("");
  const [mbid, setMbid] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; details: ValidationError[] } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const trimmed = query.trim();
  const debounced = useDebouncedValue(trimmed, ARTIST_SEARCH_DEBOUNCE_MS);
  const activeQuery = trimmed === "" ? "" : debounced.trim();
  const searchPath =
    activeQuery.length >= ARTIST_SEARCH_MIN_CHARS
      ? `/api/taste/artists?q=${encodeURIComponent(activeQuery)}`
      : null;
  const search = useApi<TasteArtistsResponse>(searchPath);

  // Portraits are decoration: requested only once there are hits to decorate,
  // and never allowed to hold the search itself.
  const artPath =
    searchPath !== null && (search.data?.artists.length ?? 0) > 0
      ? `/api/taste/artists/images?q=${encodeURIComponent(activeQuery)}`
      : null;
  const art = useApi<TasteArtistImagesResponse>(artPath);

  // A saved entry with no name is one migrated before names were stored. One
  // resolve names it and fills the row; the guard stops a reload loop if the
  // provider is down and the next read still has no name.
  const unresolvedPaths = ids
    .filter((entry) => entry.name === null)
    .map((entry) => entry.mbid);
  const resolvedPath =
    unresolvedPaths.length === 0
      ? null
      : `/api/taste/artists?mbids=${unresolvedPaths.map(encodeURIComponent).join(",")}`;
  const resolved = useApi<TasteArtistsResponse>(resolvedPath);
  const askedForNames = useRef<string | null>(null);
  const unresolvedKey = unresolvedPaths.join(",");

  useEffect(() => {
    if (resolved.data === null || unresolvedKey === "") return;
    if (!resolved.data.artists.some((artist) => artist.name !== null)) return;
    // One reload per unresolved set: if the provider names some rows and not
    // others, the next read has a smaller set and may ask again; a failed
    // resolve names nothing and does not loop.
    if (askedForNames.current === unresolvedKey) return;
    askedForNames.current = unresolvedKey;
    onChanged();
  }, [resolved.data, onChanged, unresolvedKey]);

  const resolvedByMbid = new Map<string, TasteArtistView>();
  for (const artist of resolved.data?.artists ?? []) {
    resolvedByMbid.set(artist.mbid.toLowerCase(), artist);
  }

  const imagesByName = new Map<string, string>();
  for (const image of art.data?.images ?? []) {
    imagesByName.set(foldArtistName(image.name), image.url);
  }
  const candidatesByName = new Map<string, TasteArtistView[]>();
  for (const artist of search.data?.artists ?? []) {
    const key = foldArtistName(artist.name ?? "");
    const peers = candidatesByName.get(key) ?? [];
    peers.push(artist);
    candidatesByName.set(key, peers);
  }
  function imageFor(artist: TasteArtistView): string | null {
    const key = foldArtistName(artist.name ?? "");
    const peers = candidatesByName.get(key) ?? [];
    // The portrait service answers per name, not per MusicBrainz id. When two
    // hits share a name, attach it to the highest-scoring hit only, because a
    // face beside both would claim they are the same act. A tie stays bare.
    if (peers.length > 1) {
      const scores = peers.map((peer) => peer.score ?? -1);
      const best = Math.max(...scores);
      if (best < 0) return null;
      if ((artist.score ?? -1) !== best) return null;
      if (scores.filter((score) => score === best).length > 1) return null;
    }
    return imagesByName.get(key) ?? null;
  }

  async function write(
    action: () => Promise<TasteArtistWriteResponse>,
    done: (payload: TasteArtistWriteResponse) => string,
  ): Promise<boolean> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const payload = await action();
      setNotice(done(payload));
      onChanged();
      return true;
    } catch (failure) {
      setError({ message: errorText(failure), details: validationDetailsOf(failure) });
      return false;
    } finally {
      setBusy(false);
    }
  }

  function add(artist: TasteArtistView): Promise<boolean> {
    return write(
      () =>
        apiJson<TasteArtistWriteResponse>("/api/taste/artists", "POST", {
          role,
          mbid: artist.mbid,
          name: artist.name,
          disambiguation: artist.disambiguation ?? null,
        }),
      (payload) =>
        `Added ${payload.artist?.name ?? artist.name ?? artist.mbid} to ${
          role === "seed" ? "saved" : "blocked"
        } artists.`,
    ).then((added) => {
      if (added) setQuery("");
      return added;
    });
  }

  function remove(entry: TasteArtistEntry): Promise<boolean> {
    return write(
      () =>
        apiJson<TasteArtistWriteResponse>(
          `/api/taste/artists/${role}/${encodeURIComponent(entry.mbid)}`,
          "DELETE",
          {},
        ),
      () => `Removed ${entry.name ?? entry.mbid}.`,
    );
  }

  async function addTyped(): Promise<void> {
    const id = mbid.trim();
    if (id.length === 0) {
      setError({ message: "Paste a MusicBrainz id first.", details: [] });
      return;
    }
    // The server resolves the name for a pasted id; a provider outage still
    // stores the id, and the list shows it bare until a lookup can name it.
    const saved = await write(
      () =>
        apiJson<TasteArtistWriteResponse>("/api/taste/artists", "POST", { role, mbid: id }),
      (payload) =>
        `Added ${payload.artist?.name ?? id} to ${role === "seed" ? "saved" : "blocked"} artists.`,
    );
    if (saved) setMbid("");
  }

  const unavailable = resolvedPath !== null ? resolved.data?.unavailable : undefined;
  const lookupUnavailable = searchPath !== null ? search.data?.unavailable : undefined;
  const tooShort = trimmed.length > 0 && trimmed.length < ARTIST_SEARCH_MIN_CHARS;

  return (
    <div className="stack" style={{ gap: 12 }}>
      <div>
        <div className="card-title">{title}</div>
        <div className="card-sub">{subtitle}</div>
      </div>

      {notice !== null && (
        <div className="small" style={{ color: "var(--green)" }}>
          {notice}
        </div>
      )}

      {error !== null && (
        <ErrorNote>
          <strong>Nothing was written.</strong> {error.message}
          {error.details.length > 0 && (
            <ul style={{ margin: "6px 0 0 18px" }}>
              {error.details.map((detail) => (
                <li key={`${detail.path}-${detail.message}`}>
                  <span className="mono">{detail.path}</span> — {detail.message}
                </li>
              ))}
            </ul>
          )}
        </ErrorNote>
      )}

      <div className="field">
        <span className="field-label">Search by name</span>
        <input
          className="input"
          type="search"
          aria-label={`Search ${role} artists`}
          placeholder={`At least ${ARTIST_SEARCH_MIN_CHARS} characters`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          disabled={busy}
        />
        <span className="field-hint">
          The name and portrait are display; the MusicBrainz id is what is saved.
        </span>
      </div>

      {tooShort && (
        <div className="field-hint">
          Type at least {ARTIST_SEARCH_MIN_CHARS} characters to search.
        </div>
      )}

      {lookupUnavailable !== undefined && (
        <div className="field-hint" style={{ color: "var(--amber)" }}>
          The artist lookup is unavailable: {lookupUnavailable}. Paste an id below instead —
          no name is guessed here.
        </div>
      )}

      {searchPath !== null && lookupUnavailable === undefined && (
        search.loading ? (
          <Loading label="Searching" />
        ) : search.error !== null ? (
          // An outage is the same situation as an unconfigured provider for
          // this picker: the list cannot be searched, and the id field below
          // still works. Saying so beats a bare failure the person must decode.
          <div className="stack" style={{ gap: 6 }}>
            <ErrorNote>{search.error}</ErrorNote>
            <div className="field-hint">
              Paste a MusicBrainz id below instead — no name is guessed here.
            </div>
          </div>
        ) : search.data !== null && search.data.artists.length === 0 ? (
          <div className="field-hint">No artist matched “{activeQuery}”.</div>
        ) : (
          <ul className="artist-results">
            {(search.data?.artists ?? []).map((artist) => {
              const stored = ids.some(
                (entry) => entry.mbid.toLowerCase() === artist.mbid.toLowerCase(),
              );
              const span = spanOf(artist);
              const place = artist.area ?? artist.country;
              const facts = [artist.type, place, span].filter(
                (part): part is string => typeof part === "string" && part.length > 0,
              );
              return (
                <li key={artist.mbid} className="artist-result" aria-label={ariaLabelOf(artist, role)}>
                  <ArtistAvatar
                    id={artist.mbid}
                    name={artist.name}
                    url={imageFor(artist)}
                  />
                  <div className="artist-result-body">
                    <div className="artist-result-name">{artist.name ?? artist.mbid}</div>
                    {facts.length > 0 && (
                      <div className="small faint">{facts.join(" · ")}</div>
                    )}
                    {artist.disambiguation !== null && artist.disambiguation !== undefined && (
                      <div className="small faint">{artist.disambiguation}</div>
                    )}
                    {artist.matchedAlias !== null && artist.matchedAlias !== undefined && (
                      <div className="small faint">matched “{artist.matchedAlias}”</div>
                    )}
                    {(artist.tags?.length ?? 0) > 0 && (
                      <div className="small faint">{artist.tags?.join(" · ")}</div>
                    )}
                    {artist.profileUrl !== null && artist.profileUrl !== undefined && (
                      <a
                        className="small"
                        href={artist.profileUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        MusicBrainz ↗
                      </a>
                    )}
                  </div>
                  <div className="artist-result-action">
                    <Button small variant="ghost" onClick={() => onOpen({
                      id: artist.mbid, mbid: artist.mbid, media: "music",
                      title: artist.name ?? artist.mbid, image: imageFor(artist),
                    })}>Details</Button>
                    {stored ? (
                      <Badge tone="neutral">stored</Badge>
                    ) : (
                      <Button small onClick={() => void add(artist)} disabled={busy}>
                        {labelOf(role)}
                      </Button>
                    )}
                    {artist.score !== null && artist.score !== undefined && (
                      <span className="small faint">{artist.score}%</span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )
      )}

      <div className="field">
        <span className="field-label">Add by MBID</span>
        <div className="row" style={{ alignItems: "stretch" }}>
          <input
            className="input"
            type="text"
            pattern={MBID_PATTERN}
            title="8-4-4-4-12 hex MusicBrainz id"
            aria-label={`MusicBrainz id for ${role}`}
            placeholder="8-4-4-4-12 hex MusicBrainz id"
            value={mbid}
            onChange={(event) => setMbid(event.target.value)}
            disabled={busy}
          />
          <Button small onClick={() => void addTyped()} disabled={busy || mbid.trim().length === 0}>
            Add id
          </Button>
        </div>
        <span className="field-hint">
          The canonical id shape only; the server resolves its name when a provider is configured.
        </span>
      </div>

      {unavailable !== undefined && (
        <div className="field-hint" style={{ color: "var(--amber)" }}>
          Names cannot be resolved: {unavailable}. The ids below are stored and will be
          shown by name as soon as a provider is configured.
        </div>
      )}

      {resolved.error !== null && (
        <div className="field-hint" style={{ color: "var(--amber)" }}>
          The name lookup failed: {resolved.error}. The stored ids are still shown, because
          an id is the identity and a name is only display.
        </div>
      )}

      <div className="field">
        {ids.length === 0 ? (
          <Empty title={`No ${role === "seed" ? "saved" : "blocked"} artists yet`} />
        ) : (
          <Collection
            label={title} layout="list" onOpen={onOpen}
            tiles={ids.map((entry) => {
              const resolvedEntry = resolvedByMbid.get(entry.mbid.toLowerCase());
              const name = entry.name ?? resolvedEntry?.name ?? null;
              const disambiguation = entry.disambiguation ?? resolvedEntry?.disambiguation ?? null;
              return {
                id: entry.mbid, mbid: entry.mbid, title: name ?? entry.mbid, media: "music",
                image: portraits.get(entry.mbid) ?? null, description: disambiguation ?? undefined,
                entry,
              } as const;
            })}
            action={(tile) => <Button small variant="ghost" onClick={() => void remove(tile.entry)} disabled={busy}
              ariaLabel={`Remove ${tile.title}`}>Remove</Button>}
          />
        )}
      </div>
    </div>
  );
}
