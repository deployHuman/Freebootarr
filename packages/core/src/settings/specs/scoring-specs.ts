/** Scoring weights, taste lists and radio evidence leaf specs. */

import type { SettingSpecEntry } from "./spec-types.js";

export const SCORING_SPECS: Readonly<Record<string, SettingSpecEntry>> = {
  "weights.chart": { kind: "number", group: "scoring", scope: "music", min: 0, max: 20, unit: "multiplier" },
  "weights.relevance": { kind: "number", group: "scoring", min: 0, max: 20, unit: "multiplier" },
  "weights.popularity": { kind: "number", group: "scoring", min: 0, max: 20, unit: "multiplier" },
  "weights.recency": { kind: "number", group: "scoring", min: 0, max: 20, unit: "multiplier" },
  "weights.radio": { kind: "number", group: "scoring", scope: "music", min: 0, max: 20, unit: "multiplier" },
  min_score: { kind: "number", group: "scoring", min: 0, max: 10 },
  lookback_days: { kind: "number", group: "scoring", min: 1, max: 90, unit: "days" },
  max_subjects: { kind: "number", group: "scoring", min: 1, max: 500, unit: "count" },
  genre_top_n: { kind: "integer", group: "taste", scope: "music", min: 1, max: 200, unit: "count" },
  preferred_genres: {
    kind: "map",
    group: "taste",
    scope: "music",
    itemKind: "number",
    min: 0,
    max: 100,
    opaque: true,
  },
  extra_genres: { kind: "list", group: "taste", scope: "music", itemKind: "genre" },
  exclude_genres: { kind: "list", group: "taste", scope: "music", itemKind: "genre" },
  "radio.stations": { kind: "list", group: "radio", scope: "music", itemKind: "string" },
  "radio.station_labels": {
    kind: "map",
    group: "radio",
    scope: "music",
    itemKind: "string",
    opaque: true,
  },
  "radio.country": { kind: "region", group: "radio", scope: "music", allowEmpty: true },
  "radio.language": { kind: "language", group: "radio", scope: "music", allowEmpty: true },
  "radio.min_plays": { kind: "number", group: "radio", scope: "music", min: 1, unit: "count" },
};
