import type { MediaServerImplementation, ProviderImplementation } from "../../lib/types";
import type { DiscoveredTarget } from "./AddDiscovered";

/**
 * Which add panel is open. A scan hit and a typed address feed the same two
 * panels, so a manual pick is stored by exactly the code path a scan uses.
 */
export type PendingPanel =
  | {
      readonly kind: "client";
      readonly target: DiscoveredTarget;
      readonly implementation: ProviderImplementation;
    }
  | {
      readonly kind: "integration";
      readonly target: DiscoveredTarget;
      readonly implementation: MediaServerImplementation;
    };
