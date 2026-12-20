/** Automatic acquisition bounds. */

import type { SettingSpecEntry } from "./spec-types.js";

export const ACQUISITION_AUTO_SPECS: Readonly<Record<string, SettingSpecEntry>> = {
  "acquisition.auto.max_items_per_run": {
    kind: "integer",
    group: "acquisition",
    min: 1,
    max: 100,
    unit: "count",
    help: "Most wanted items one automatic acquisition tick may search.",
  },
  "acquisition.auto.max_grabs_per_run": {
    kind: "integer",
    group: "acquisition",
    min: 1,
    max: 100,
    unit: "count",
    help: "Most grabs one automatic acquisition tick may send.",
  },
  "acquisition.auto.search_limit": {
    kind: "integer",
    group: "acquisition",
    min: 5,
    max: 100,
    unit: "count",
    help: "Per-indexer result limit used when searching for a wanted release.",
  },
  "acquisition.auto.retry_after_hours": {
    kind: "integer",
    group: "acquisition",
    min: 0,
    max: 168,
    unit: "hours",
    help: "How long a wanted item waits after an unsuccessful acquisition attempt; 0 retries on every tick.",
  },
};
