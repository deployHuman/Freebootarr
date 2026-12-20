import type { MediaQualityGate, MediaResponse, MediaRow, MediaType } from "./types";
import { invalidateApi } from "./useApi";

export const MEDIA_LABELS: Readonly<Record<MediaType, string>> = {
  music: "Music",
  movie: "Movies",
  tv: "TV",
};

/** A single media type's name, as the setup wizard's choices show it. */
export function mediaLabel(type: MediaType): string {
  return type === "tv" ? "TV" : type.charAt(0).toUpperCase() + type.slice(1);
}

export function mediaRowOf(
  response: MediaResponse | null | undefined,
  type: MediaType,
): MediaRow | undefined {
  return response?.media?.find((row) => row.mediaType === type);
}

export function mediaSettingsHref(type: MediaType, anchor?: string): string {
  const base = `/settings?scope=${encodeURIComponent(type)}&category=media`;
  return anchor === undefined ? base : `${base}#setting-media.${type}.${anchor}`;
}

export function qualityGateText(gate: MediaQualityGate | undefined): string | null {
  if (gate === undefined) return null;
  const profile = gate.profile === "any" ? "any quality" : gate.profile;
  const ceiling = (gate.ceiling ?? "any") === "any" ? "any ceiling" : `ceiling ${gate.ceiling}`;
  const cutoff = gate.cutoff === "none" ? "no cutoff" : gate.cutoff;
  return `profile ${profile} · ${ceiling} · cutoff ${cutoff} · upgrades ${gate.upgradeAllowed ? "on" : "off"}`;
}

export function refreshDiscovery(): void {
  invalidateApi("/api/discover", "/api/discover/search", "/api/discover/music", "/api/wanted",
    "/api/wanted/domains", "/api/media", "/api/library/catalog", "/api/taste");
}
