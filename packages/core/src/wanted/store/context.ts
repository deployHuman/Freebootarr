import type { MediaType } from "../../domain.js";
import type { WantedCapacity, WantedLimits } from "../limits.js";
import type { WantedItem } from "../types.js";

/** The narrow seam a collaborator needs from the owning store. */
export interface WantedStoreContext {
  items(): readonly WantedItem[];
  clock(): string;
  limitsOf(mediaType: MediaType): WantedLimits;
  capacity(mediaType: MediaType, at: string): WantedCapacity;
  commit(items: WantedItem[]): void;
}
