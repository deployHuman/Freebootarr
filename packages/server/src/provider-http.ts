/**
 * Re-exports the shared provider failure→HTTP translation and runs a provider
 * call through it.
 *
 * A provider refusal is an answer about the outside world, not a bug in this
 * process. The mapping itself lives in `failure-http.ts` so every route turns
 * "MusicBrainz could not be reached" into the same answer rather than a bare
 * 500.
 */

import { ProviderError } from "@freebootarr/core";
import { providerHttpError } from "./failure-http.js";

export { providerHttpError };

/** Run one provider call, translating its refusal; a bug still escapes as a bug. */
export async function callProvider<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (ProviderError.is(error)) throw providerHttpError(error);
    throw error;
  }
}
