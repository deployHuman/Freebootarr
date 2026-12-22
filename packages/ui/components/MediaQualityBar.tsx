"use client";

import Link from "next/link";
import {
  MEDIA_LABELS,
  mediaSettingsHref,
  qualityGateText,
} from "../lib/media-quality";
import type { MediaQualityGate, MediaType } from "../lib/types";
import { WarningNote } from "./ui";

export function QualityGateBar({
  mediaType,
  quality,
}: {
  mediaType: MediaType;
  quality?: MediaQualityGate | undefined;
}) {
  const label = MEDIA_LABELS[mediaType];
  const summary = qualityGateText(quality);
  return (
    <div className="quality-gate-bar">
      <span className="small muted">
        {label} quality gate{summary === null ? "" : `: ${summary}`}
      </span>
      <Link className="chip quick-link" href={mediaSettingsHref(mediaType, "quality.profile")}>
        Quality gate settings
      </Link>
    </div>
  );
}

export function AcquisitionOffNotice({
  mediaType,
  acquire,
}: {
  mediaType: MediaType;
  acquire?: boolean | undefined;
}) {
  if (acquire !== false) return null;
  const label = MEDIA_LABELS[mediaType];
  return (
    <WarningNote title={`Auto-download is off for ${label}.`}>
      Wanted items are saved, but nothing is searching for or grabbing them automatically while
      auto-download is off. <Link href={mediaSettingsHref(mediaType, "acquire")}>Turn on auto-download</Link>{" "}
      in Settings → {label} → Library & quality.
    </WarningNote>
  );
}
