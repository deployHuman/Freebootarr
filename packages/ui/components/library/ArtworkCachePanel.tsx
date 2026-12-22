"use client";

/**
 * The local artwork cache panel on Library → Metadata & artwork.
 *
 * A cache that grows has to be visible, or the first question it raises is
 * "why is my disk full". This renders the same facts the route reports: how
 * many images, how much of the ceiling they use, how much room the volume has
 * left, and how old the oldest copy is. This is a provider-image cache outside
 * the media folders, not the library sidecars a write produces.
 *
 * A prune previews before it removes. The server defaults to dry-run and this
 * panel asks for a preview explicitly, then applies the exact report it showed —
 * the same preview → apply shape the import API uses.
 */

import { useState } from "react";
import { apiJson, errorText } from "../../lib/api";
import { formatIecBytes } from "../../lib/bytes";
import { invalidateApi, useApi } from "../../lib/useApi";
import type { ArtworkCacheResponse, ArtworkFetchResponse, ArtworkPruneResponse } from "../../lib/types";
import { Button, ErrorNote } from "../ui";

function humanBytes(bytes: number | null): string {
  return bytes === null ? "unknown" : formatIecBytes(bytes);
}

function freshness(fetchedAt: string | null): string {
  if (fetchedAt === null) return "nothing cached yet";
  const then = Date.parse(fetchedAt);
  if (!Number.isFinite(then)) return fetchedAt;
  const days = Math.floor((Date.now() - then) / 86_400_000);
  if (days <= 0) return "today";
  return days === 1 ? "yesterday" : `${days} days ago`;
}

export function ArtworkCachePanel() {
  const cache = useApi<ArtworkCacheResponse>("/api/artwork/cache");
  const [busy, setBusy] = useState<"fetch" | "prune" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ArtworkPruneResponse | null>(null);

  const stats = cache.data?.cache ?? null;

  async function fetchMissing(): Promise<void> {
    setBusy("fetch");
    setError(null);
    setMessage(null);
    try {
      const result = await apiJson<ArtworkFetchResponse>("/api/artwork/cache/fetch", "POST", {
        dryRun: false,
      });
      setMessage(
        result.requested === 0
          ? "Every referenced image is already cached."
          : `Fetched ${result.fetched} of ${result.requested} missing image${result.requested === 1 ? "" : "s"}` +
            ` (${humanBytes(result.bytes)})${result.failed > 0 ? `; ${result.failed} could not be fetched.` : "."}`,
      );
      invalidateApi("/api/artwork/cache");
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  async function previewPrune(): Promise<void> {
    setBusy("prune");
    setError(null);
    setMessage(null);
    try {
      const result = await apiJson<ArtworkPruneResponse>("/api/artwork/cache/prune", "POST", {
        dryRun: true,
      });
      setPreview(result);
      setMessage(
        result.removed === 0
          ? "Nothing is old enough or large enough to prune."
          : `A prune would remove ${result.removed} image${result.removed === 1 ? "" : "s"} (${humanBytes(result.bytesFreed)}).`,
      );
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  async function applyPrune(): Promise<void> {
    setBusy("prune");
    setError(null);
    try {
      const result = await apiJson<ArtworkPruneResponse>("/api/artwork/cache/prune", "POST", {
        dryRun: false,
      });
      setMessage(
        `Removed ${result.removed} image${result.removed === 1 ? "" : "s"} (${humanBytes(result.bytesFreed)}).`,
      );
      setPreview(null);
      invalidateApi("/api/artwork/cache");
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  if (cache.data === null) {
    return (
      <div className="settings-artwork-cache" role="status">
        {cache.loading ? "Reading the artwork cache…" : cache.error ?? "The artwork cache is unavailable."}
      </div>
    );
  }
  if (stats === null) return null;

  const usedRatio =
    stats.maxTotalBytes > 0 ? Math.min(stats.bytes / stats.maxTotalBytes, 1) : 0;
  const ready = stats.images > 0 && stats.writable;

  return (
    <section className="settings-artwork-cache" aria-label="Cover artwork cache">
      <dl className="settings-artwork-facts">
        <div>
          <dt>Location</dt>
          <dd className="mono">{stats.dir}</dd>
        </div>
        <div>
          <dt>Images</dt>
          <dd>{stats.images.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Used</dt>
          <dd>
            {humanBytes(stats.bytes)} of {humanBytes(stats.maxTotalBytes)}
            <progress value={usedRatio} max={1} aria-label="Artwork cache used" style={{ display: "block", width: "100%" }} />
          </dd>
        </div>
        <div>
          <dt>Free on the volume</dt>
          <dd>{humanBytes(stats.freeBytes)}</dd>
        </div>
        <div>
          <dt>Oldest image</dt>
          <dd>{freshness(stats.oldestFetchedAt)}</dd>
        </div>
        <div>
          <dt>Newest image</dt>
          <dd>{freshness(stats.newestFetchedAt)}</dd>
        </div>
      </dl>

      <p className="setup-hint" data-testid="artwork-ready">
        {ready
          ? "Provider images are cached outside your media folders. Pages load posters from here, and a library write copies from the cache instead of downloading them again."
          : stats.images === 0
            ? "Nothing is cached yet. Posters and covers will be fetched the first time a title is shown."
            : "The cache directory is not writable, so images are served but nothing new can be stored."}
      </p>
      {!stats.enabled && (
        <p className="setup-hint">
          The cache is switched off in Settings → Media → Metadata &amp; artwork; every poster falls back
          to the provider. Turn it on there to keep local copies.
        </p>
      )}

      <div className="toolbar" style={{ gap: 8, flexWrap: "wrap" }}>
        <Button small variant="primary" onClick={() => void fetchMissing()} disabled={busy !== null || !stats.enabled}>
          {busy === "fetch" ? "Fetching…" : "Fetch missing artwork"}
        </Button>
        <Button small variant="ghost" onClick={() => void previewPrune()} disabled={busy !== null}>
          {busy === "prune" && preview === null ? "Checking…" : "Preview prune"}
        </Button>
        {preview !== null && preview.removed > 0 && (
          <Button small variant="primary" onClick={() => void applyPrune()} disabled={busy !== null}>
            Remove {preview.removed} image{preview.removed === 1 ? "" : "s"}
          </Button>
        )}
      </div>

      {message !== null && <p className="setup-success" role="status">{message}</p>}
      {error !== null && <ErrorNote>{error}</ErrorNote>}
    </section>
  );
}
