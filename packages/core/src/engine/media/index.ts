/**
 * The three default policies, built fresh on request.
 *
 * A factory, not a module-level singleton: tests and plugins need an isolated
 * registry, and a shared singleton would make one test's registration leak
 * into the next.
 */

import { type MediaPolicy } from "../registry.js";
import { createMoviePolicy, type MovieCandidate } from "./movie.js";
import { createMusicPolicy, type MusicCandidate } from "./music.js";
import { createTvPolicy, type TvCandidate } from "./tv.js";

export * from "./movie.js";
export * from "./music.js";
export * from "./tv.js";

export interface Policies {
  readonly tv: MediaPolicy<TvCandidate>;
  readonly movie: MediaPolicy<MovieCandidate>;
  readonly music: MediaPolicy<MusicCandidate>;
}

export function createPolicies(): Policies {
  return {
    tv: createTvPolicy(),
    movie: createMoviePolicy(),
    music: createMusicPolicy(),
  };
}
