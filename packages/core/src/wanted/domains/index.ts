/** The three domains that ship with core, all with no sources. */
import { WantedRegistry } from "../registry.js";
import { createMovieDomain } from "./movie.js";
import { createMusicDomain } from "./music.js";
import { createTvDomain } from "./tv.js";

export * from "./movie.js";
export * from "./music.js";
export * from "./tv.js";

/**
 * A fresh registry per caller. No source is configured: music's real sources
 * are the Overture pipeline, and movie/TV sources arrive with the metadata
 * provider. A domain without sources is valid and reports itself as such.
 */
export function defaultRegistry(): WantedRegistry {
  return new WantedRegistry()
    .register(createMusicDomain())
    .register(createMovieDomain())
    .register(createTvDomain());
}
