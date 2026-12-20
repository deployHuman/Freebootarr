/**
 * The acquisition route: the one place a grab is asked for.
 *
 * A router module, in the style of `wanted.ts` and `downloads.ts`:
 * `handleAcquisition` returns true when it handled the request and false
 * otherwise, so the parent mounts it with one line.
 *
 * This is the composition the repository was missing. `GrabManager` existed in
 * `core/downloads` with tests and no caller, so every grab route was a read
 * model over a store nobody wrote. The manager is constructed here, from the
 * download clients the provider registry resolved, and it writes through
 * `deps.store` — which must be the same instance `downloads.ts` reads, or the
 * queue answers an honest empty list forever.
 *
 * A client that cannot be built is **skipped and named**, never fatal. One
 * misconfigured client must not make every grab a 500, for the same reason one
 * broken indexer must not fail every search: the route reports the skip with
 * its reason, and the operator fixes it. The discipline is `search-deps.ts`'s,
 * deliberately, so the two resolutions cannot drift.
 *
 * The link is never echoed. A Torznab URL carries the indexer's apikey and a
 * magnet can carry a tracker passkey; this API is read from a terminal whose
 * output is logged, so the response names the release and the client, never the
 * link, and the manager's own log lines carry neither.
 *
 * The implementation lives under `./acquisition/`, split by responsibility:
 * client resolution, grab-manager construction and default deps, deliverability
 * preflight, candidate resolution, the guarded grab request, wanted-candidate
 * preview/grab, wanted-acquire transports and the HTTP router. This module is
 * the public barrel for those pieces.
 */

export { defaultAcquisitionDeps, type AcquisitionDeps } from "./acquisition/deps.js";
export {
  downloadClients,
  type AcquisitionClientView,
  type ResolvedDownloadClients,
  type UnavailableClient,
} from "./acquisition/clients.js";
export {
  buildGrabManager,
  type BuildGrabManagerOptions,
  type BuiltGrabManager,
} from "./acquisition/grab-manager.js";
export { assertGrabDeliverable } from "./acquisition/deliverable.js";
export {
  resolveGrabCandidate,
  type CandidateGrabRef,
  type ResolvedCandidate,
} from "./acquisition/candidate.js";
export { grabCandidate, performGrabRequest } from "./acquisition/grab-request.js";
export {
  annotateWantedCandidates,
  grabWantedCandidate,
  type WantedCandidateGrabInput,
  type WantedCandidateGrabOutcome,
  type WantedCandidateGrabPreview,
} from "./acquisition/wanted-candidates.js";
export {
  subjectIdsWithActiveGrabs,
  wantedAcquireTransports,
  type WantedAcquireTransports,
} from "./acquisition/transports.js";
export { handleAcquisition } from "./acquisition/router.js";
