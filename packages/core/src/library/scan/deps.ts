import type { Settings } from "../../settings/specs.js";
import type { AdoptionRater } from "../rating.js";
import type { FingerprintProvider } from "../fingerprint.js";
import type { IdentitySource } from "../identity-source.js";
import type { metadataReleaseLookup, ReleaseLookup } from "../lookup.js";
import type { LibraryScan, LibraryScanRequest } from "../scan-types.js";

export interface LibraryScanDeps {
  readonly rater?: AdoptionRater | undefined;
  /** MusicBrainz, already throttled and cached by the metadata composition. */
  readonly metadata?: { readonly provider: Parameters<typeof metadataReleaseLookup>[0] } | undefined;
  /** A direct rung-4 seam; tests pass a fake, production uses `metadata`. */
  readonly lookup?: ReleaseLookup | undefined;
  readonly fingerprint?: FingerprintProvider | undefined;
  /** Another app's own record, when the operator configured one. */
  readonly identitySource?: IdentitySource | undefined;
  readonly settings?: Settings | undefined;
  readonly clock?: (() => Date) | undefined;
  readonly now?: (() => number) | undefined;
  readonly signal?: AbortSignal | undefined;
  /**
   * Awaited between files. The route passes the foreground gate so a scan
   * yields to a person's request instead of queueing it behind a whole album.
   */
  readonly pause?: (() => Promise<void>) | undefined;
  readonly onProgress?: ((scan: LibraryScan) => void) | undefined;
  /**
   * Runs after the walk reaches a terminal state. The scan itself never writes
   * library rows; composition uses this seam for the opt-in auto-import and
   * metadata refresh. It is awaited by `runLibraryScan` and left in the
   * background by `startLibraryScan`, which already returned to the caller.
   */
  readonly onFinished?:
    | ((scan: LibraryScan, request: LibraryScanRequest) => Promise<void> | void)
    | undefined;
}

export function nowIso(deps: LibraryScanDeps): string {
  return (deps.clock?.() ?? new Date()).toISOString();
}
