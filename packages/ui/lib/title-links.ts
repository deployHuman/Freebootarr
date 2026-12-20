/** Deep links to the full-size title views inside the Library and Discover workspaces. */

import type { MediaType } from "./types";

export function libraryTitleHref(catalogKey: string, media?: MediaType | "all"): string {
  const params = new URLSearchParams({ detail: catalogKey });
  if (media !== undefined && media !== "all") params.set("media", media);
  return `/library?${params}`;
}

export function discoverTitleHref(catalogKey: string): string {
  return `/discover?${new URLSearchParams({ detail: catalogKey })}`;
}

export function tmdbImageUrl(path: string | null | undefined, size: string): string | null {
  return path === null || path === undefined || !path.startsWith("/") || path.includes("..")
    ? null
    : `https://image.tmdb.org/t/p/${size}${path}`;
}
