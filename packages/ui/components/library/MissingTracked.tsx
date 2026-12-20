"use client";

import Link from "next/link";
import { useState } from "react";
import { apiJson, errorText } from "../../lib/api";
import type { LibraryBackfillReport, MediaType } from "../../lib/types";
import { Button, Card, ErrorNote, Field } from "../ui";

export function MissingTracked({ onChanged }: { onChanged: () => void }) {
  const [preview, setPreview] = useState<LibraryBackfillReport | null>(null);
  const [applied, setApplied] = useState<LibraryBackfillReport | null>(null);
  const [offset, setOffset] = useState(0);
  const [media, setMedia] = useState<MediaType | "">("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(dryRun: boolean, start = offset) {
    setBusy(true);
    setError(null);
    try {
      const report = await apiJson<LibraryBackfillReport>("/api/library/backfill", "POST",
        { dryRun, ...(start === 0 ? {} : { offset: start }), ...(media === "" ? {} : { mediaType: media }) });
      setOffset(start);
      if (dryRun) {
        setPreview(report);
        setApplied(null);
      } else {
        setPreview(null);
        setApplied(report);
        onChanged();
      }
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  const next = applied?.nextOffset ?? preview?.nextOffset ?? null;
  return (
    <Card title="Find missing tracked items" subtitle="Add missing movies and music to Wanted only if their tracking is set to All.">
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      <div className="toolbar">
        <Field label="Media type">
          <select className="select" value={media} disabled={busy} onChange={(event) => {
            const value = event.target.value;
            setMedia(value === "movie" || value === "music" ? value : "");
            setOffset(0);
            setPreview(null);
            setApplied(null);
          }}>
            <option value="">All supported media</option>
            <option value="movie">Movies</option>
            <option value="music">Music</option>
          </select>
        </Field>
        <Button small disabled={busy} onClick={() => void run(true, 0)}>Preview missing items</Button>
        {preview !== null && preview.wouldCreate > 0 && (
          <Button small variant="primary" disabled={busy} onClick={() => void run(false)}>Add to Wanted</Button>
        )}
        {next !== null && (preview === null || preview.wouldCreate === 0) && (
          <Button small disabled={busy} onClick={() => void run(true, next)}>Preview next batch</Button>
        )}
      </div>
      {preview !== null && <>
        <p role="status">{preview.wouldCreate} to add · {preview.scanned} checked</p>
        {preview.wouldCreate > 0 && <ul>
          {preview.items.filter((item) => item.action === "would-create").map((item) => (
            <li key={item.catalogKey}>{item.subjectName}</li>
          ))}
        </ul>}
      </>}
      {applied !== null && (
        <p role="status">Added {applied.created} to <Link href="/discover?view=wanted">Wanted</Link>.</p>
      )}
    </Card>
  );
}
