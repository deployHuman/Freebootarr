/** The two Discover card mutations, shared by the grid menu and the title view. */

import { apiJson } from "./api";

export type DiscoverMedia = "movie" | "tv";
export type TvWantMode = "latest" | "all";

export interface DiscoverWantOptions {
  readonly mode?: TvWantMode | undefined;
  readonly quality?: "best" | undefined;
}

export interface DiscoverWantResult {
  readonly seasons: readonly number[];
}

export function wantDiscoverTitle(
  media: DiscoverMedia,
  tmdbId: string,
  options: DiscoverWantOptions = {},
): Promise<DiscoverWantResult> {
  return apiJson<DiscoverWantResult>("/api/discover/want", "POST", {
    media,
    tmdbId,
    ...(media === "tv" && options.mode !== undefined ? { mode: options.mode } : {}),
    ...(options.quality === "best" ? { quality: "best" } : {}),
  });
}

export async function dismissDiscoverTitle(media: DiscoverMedia, tmdbId: string): Promise<void> {
  await apiJson("/api/discover/dismiss", "POST", { media, tmdbId });
}
