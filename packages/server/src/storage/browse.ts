import { browseSynology } from "./synology-browse.js";
import { browseTrueNas } from "./truenas-browse.js";
import type { StorageBrowseAnswer, StorageBrowseInput } from "./types.js";

/** The injected transport replaces the wire, not the vendor decision above it. */
export async function browseDevice(input: StorageBrowseInput): Promise<StorageBrowseAnswer> {
  if (input.device.vendor === "synology") return browseSynology(input);
  return browseTrueNas(input);
}
