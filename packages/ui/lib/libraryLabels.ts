/** Human labels for the catalog vocabulary shown on Library title pages. */

import type { CatalogMetadataState, LibraryRow } from "./types";

export const METADATA_STATE_LABEL: Readonly<Record<CatalogMetadataState, string>> = {
  local: "Local metadata",
  online: "Online metadata",
  partial: "Partial metadata",
  stale: "Stale metadata",
  missing: "No metadata",
  review: "Awaiting review",
};

export const FILE_ORIGIN_LABEL: Readonly<Record<LibraryRow["origin"], string>> = {
  import: "Imported",
  adopted: "From scan",
  organised: "Organised",
};
